import { once } from "node:events";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";

// A stand-in for HRT's API, for tests: the four routes the sync reads,
// answering as HRT does for an admin's key, with invented data. Each route's
// answer can be swapped for a test, and every request is recorded.

export const STAND_IN_KEY = "standin_key_0123456789abcdef0123456789abcdef";

export interface StandInAnswer {
  status?: number;
  body?: unknown;
  // Sent as-is instead of JSON.
  raw?: string;
  headers?: Record<string, string>;
  delayMs?: number;
}

// HRT's admin answers carry more than the sync uses; the extra fields here
// (counts, notes, identifiers) check that the client drops them.
export function standInData() {
  return {
    "/api/users": [
      {
        id: "user-1",
        name: "Alex Example",
        email: "alex.example@example.org",
        role: "Admin",
        employeeId: 101,
        managedDepartments: [{ id: 10, name: "Operations" }],
      },
      {
        id: "user-2",
        name: "Robin Sample",
        email: "robin.sample@example.org",
        role: "User",
        employeeId: null,
        managedDepartments: [],
      },
    ],
    "/api/locations": [
      {
        id: -1,
        name: "All locations",
        state: "ALL",
        isActive: true,
        _count: { employees: 0, activeEmployees: 0 },
      },
      {
        id: 1,
        name: "Example North",
        state: "QLD",
        isActive: true,
        _count: { employees: 2, activeEmployees: 2 },
      },
      {
        id: 2,
        name: "Example West",
        state: "WA",
        isActive: true,
        _count: { employees: 1, activeEmployees: 1 },
      },
    ],
    "/api/departments": [
      {
        id: 10,
        name: "Operations",
        isActive: true,
        parentDepartmentId: null,
        level: 0,
        managers: [
          {
            id: "user-1",
            name: "Alex Example",
            email: "alex.example@example.org",
          },
        ],
        _count: { employees: 2, activeEmployees: 2 },
      },
      {
        id: 11,
        name: "Workshop",
        isActive: true,
        parentDepartmentId: 10,
        level: 1,
        managers: [],
        _count: { employees: 1, activeEmployees: 1 },
      },
    ],
    "/api/employees?activeOnly=true": [
      employee(101, "Alexandra", "Example", "Alex", null, 10, 1),
      employee(102, "Samuel", "Sample", null, null, 11, 1),
      employee(103, "Jo", "Van der Berg", null, null, 10, 2),
    ],
  };
}

function employee(
  id: number,
  legalFirstName: string,
  legalLastName: string,
  preferredFirstName: string | null,
  preferredLastName: string | null,
  departmentId: number,
  locationId: number,
) {
  return {
    id,
    legalFirstName,
    legalLastName,
    preferredFirstName,
    preferredLastName,
    title: "Technician",
    startDate: "2024-02-01T00:00:00.000Z",
    finishDate: null as string | null,
    departmentId,
    locationId,
    notes: "Invented note that must never be kept",
    usi: "INVENTED123",
    phone: "07 0000 0000",
    mobile: "0400 000 000",
    isActive: true,
    hasPriorEmployment: false,
    status: "Permanent",
    department: { id: departmentId, name: "Department" },
    location: { id: locationId, name: "Location", state: "QLD" },
  };
}

export interface StandInHrt {
  url: string;
  requests: { path: string; authorization: string | undefined }[];
  // Replaces a route's answer until reset.
  answer: (path: string, answer: StandInAnswer) => void;
  reset: () => void;
  close: () => Promise<void>;
}

export async function startStandInHrt(): Promise<StandInHrt> {
  let overrides = new Map<string, StandInAnswer>();
  let data: Record<string, unknown> = standInData();
  const requests: StandInHrt["requests"] = [];

  const server: Server = createServer((req, res) => {
    const path = req.url ?? "/";
    const authorization = req.headers.authorization;
    requests.push({ path, authorization });

    const override = overrides.get(path);
    const send = () => {
      if (override) {
        res.writeHead(override.status ?? 200, {
          "Content-Type": "application/json",
          ...override.headers,
        });
        res.end(override.raw ?? JSON.stringify(override.body ?? null));
        return;
      }
      if (authorization !== `Bearer ${STAND_IN_KEY}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Not authenticated" }));
        return;
      }
      if (!(path in data)) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Not found" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data[path]));
    };
    if (override?.delayMs) setTimeout(send, override.delayMs);
    else send();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${String(port)}`,
    requests,
    answer: (path, answer) => {
      overrides.set(path, answer);
    },
    reset: () => {
      overrides = new Map();
      data = standInData();
      requests.length = 0;
    },
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}
