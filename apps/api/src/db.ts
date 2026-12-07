import { accessSync, constants, existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import type { SqlDriverAdapterFactory } from "@prisma/client/runtime/client";
import { ConfigError } from "./config.js";
import { type Prisma, PrismaClient } from "./generated/prisma/client.js";

// The SQLite database, through Prisma's better-sqlite3 adapter, which holds
// one connection for the whole process.
//
// Three settings matter on that connection, and the API refuses to start
// unless all three read back as set:
// - foreign keys on, so a row can't point at one that doesn't exist (SQLite
//   leaves them off unless asked);
// - WAL journal mode, so reads don't wait for a write (it's stored in the
//   file, and keeps two more files beside it);
// - a busy timeout, so a write that meets a lock (the Prisma CLI migrating,
//   a backup) waits for it instead of failing at once.
//
// And one rule the adapter doesn't keep: a query outside a transaction waits
// while one is open (gateTransactions, below; decision D39).

export type Database = PrismaClient;

// The database or a transaction's client: for reads that also run inside a
// transaction, where they must use its client (D39).
export type DatabaseClient = Database | Prisma.TransactionClient;

export const BUSY_TIMEOUT_MS = 5000;

export interface ConnectionSettings {
  foreignKeys: boolean;
  journalMode: string;
  busyTimeoutMs: number;
}

const EXPECTED: ConnectionSettings = {
  foreignKeys: true,
  journalMode: "wal",
  busyTimeoutMs: BUSY_TIMEOUT_MS,
};

// Before opening: SQLite would otherwise fail later and less clearly (a
// missing volume, or one mounted read-only). Problems name the setting, like
// any bad setting, but never repeat the path.
export function checkDatabaseFile(file: string): void {
  const setting = "DATABASE_FILE";
  const folder = dirname(file);
  try {
    if (!statSync(folder).isDirectory()) throw new Error("not a folder");
    accessSync(folder, constants.W_OK);
  } catch {
    throw new ConfigError([`${setting}'s folder must exist and be writable`]);
  }
  if (!existsSync(file)) return;
  try {
    if (!statSync(file).isFile()) throw new Error("not a file");
    accessSync(file, constants.R_OK | constants.W_OK);
  } catch {
    throw new ConfigError([`${setting} must be a file the API can write`]);
  }
}

export async function openDatabase(file: string): Promise<Database> {
  checkDatabaseFile(file);
  const db = new PrismaClient({
    adapter: gateTransactions(
      new PrismaBetterSqlite3({ url: file, timeout: BUSY_TIMEOUT_MS }),
    ),
  });
  try {
    await db.$executeRawUnsafe("PRAGMA foreign_keys = ON");
    // Answers with the mode now in force, so it's a query.
    await db.$queryRawUnsafe("PRAGMA journal_mode = WAL");

    const settings = await readConnectionSettings(db);
    const wrong = (Object.keys(EXPECTED) as (keyof ConnectionSettings)[])
      .filter((name) => settings[name] !== EXPECTED[name])
      .map((name) => `${name} is ${String(settings[name])}`);
    if (wrong.length > 0) {
      throw new Error(`SQLite didn't apply its settings: ${wrong.join(", ")}`);
    }
  } catch (error) {
    await db.$disconnect();
    throw error;
  }
  return db;
}

// The three settings as SQLite reports them. The adapter returns integers
// as BigInts.
export async function readConnectionSettings(
  db: Database,
): Promise<ConnectionSettings> {
  const [foreignKeys] = await db.$queryRawUnsafe<{ foreign_keys: bigint }[]>(
    "PRAGMA foreign_keys",
  );
  const [journal] = await db.$queryRawUnsafe<{ journal_mode: string }[]>(
    "PRAGMA journal_mode",
  );
  const [busy] = await db.$queryRawUnsafe<{ timeout: bigint }[]>(
    "PRAGMA busy_timeout",
  );
  return {
    foreignKeys: foreignKeys?.foreign_keys === 1n,
    journalMode: journal?.journal_mode ?? "unknown",
    busyTimeoutMs: Number(busy?.timeout ?? -1),
  };
}

// For the health check: whether the database answers a trivial query.
export async function databaseAnswers(db: Database): Promise<boolean> {
  try {
    await db.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

// Decision D39. The adapter holds one connection and queues transactions
// behind each other, but not other queries: one sent while a transaction is
// open (another request's, while the HRT sync writes) runs inside it, so a
// write would be lost if the transaction rolled back, and a read could see
// changes that never commit. A second connection can't fix that in one
// process: better-sqlite3 waits for SQLite's lock inside Node's only
// thread, so the transaction holding it could never finish.
//
// So this wrapper makes a query from outside any transaction wait, without
// blocking, until no transaction is open or waiting to start. Code inside a
// transaction must use the transaction's client: a query on the outer one
// would wait for the transaction, which waits for it, until the
// transaction's timeout ends it.
type Adapter = Awaited<ReturnType<SqlDriverAdapterFactory["connect"]>>;
type Transaction = Awaited<ReturnType<Adapter["startTransaction"]>>;

export function gateTransactions(
  inner: SqlDriverAdapterFactory,
): SqlDriverAdapterFactory {
  return {
    provider: inner.provider,
    adapterName: inner.adapterName,
    connect: async () => wrapAdapter(await inner.connect()),
  };
}

function wrapAdapter(adapter: Adapter): Adapter {
  // Transactions open, or asked for and waiting their turn.
  let open = 0;
  let waiting: (() => void)[] = [];

  // Resolves at once when no transaction is open, so the query that awaits
  // it runs before any transaction can begin (better-sqlite3 runs each
  // statement synchronously).
  const noTransaction = () =>
    open === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          waiting.push(resolve);
        });
  const transactionEnded = () => {
    open -= 1;
    if (open > 0) return;
    const ready = waiting;
    waiting = [];
    for (const resolve of ready) resolve();
  };

  return {
    provider: adapter.provider,
    adapterName: adapter.adapterName,
    queryRaw: async (query) => {
      await noTransaction();
      return adapter.queryRaw(query);
    },
    executeRaw: async (query) => {
      await noTransaction();
      return adapter.executeRaw(query);
    },
    executeScript: async (script) => {
      await noTransaction();
      return adapter.executeScript(script);
    },
    startTransaction: async (isolationLevel) => {
      // Counted from the moment it's asked for: once BEGIN runs, nothing
      // from outside may slip in before the transaction is returned.
      open += 1;
      let transaction: Transaction;
      try {
        transaction = await adapter.startTransaction(isolationLevel);
      } catch (error) {
        transactionEnded();
        throw error;
      }
      return wrapTransaction(transaction, transactionEnded);
    },
    dispose: () => adapter.dispose(),
    ...(adapter.getConnectionInfo
      ? { getConnectionInfo: adapter.getConnectionInfo.bind(adapter) }
      : {}),
  };
}

function wrapTransaction(
  transaction: Transaction,
  onEnd: () => void,
): Transaction {
  let ended = false;
  const end = async (finish: () => Promise<void>) => {
    try {
      await finish();
    } finally {
      if (!ended) {
        ended = true;
        onEnd();
      }
    }
  };
  return {
    provider: transaction.provider,
    adapterName: transaction.adapterName,
    options: transaction.options,
    queryRaw: (query) => transaction.queryRaw(query),
    executeRaw: (query) => transaction.executeRaw(query),
    commit: () => end(() => transaction.commit()),
    rollback: () => end(() => transaction.rollback()),
    ...(transaction.createSavepoint
      ? { createSavepoint: transaction.createSavepoint.bind(transaction) }
      : {}),
    ...(transaction.rollbackToSavepoint
      ? {
          rollbackToSavepoint:
            transaction.rollbackToSavepoint.bind(transaction),
        }
      : {}),
    ...(transaction.releaseSavepoint
      ? { releaseSavepoint: transaction.releaseSavepoint.bind(transaction) }
      : {}),
  };
}
