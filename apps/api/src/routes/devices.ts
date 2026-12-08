import {
  AddDeviceRequest,
  Device,
  DeviceList,
  DevicePairingCode,
  RenameDeviceRequest,
} from "@nextreception/contract";
import { Router } from "express";
import type { Database } from "../db.js";
import {
  addDevice,
  deleteDevice,
  listDevices,
  pairDeviceAgain,
  renameDevice,
  unpairDevice,
} from "../devices.js";
import { requireAdmin, staffOf } from "../identity.js";
import { parseBody } from "../parse-body.js";
import { sendValid } from "../respond.js";
import { NO_DEVICE, pathId } from "./path-id.js";

// Kiosk iPads (brief 3, C2), for admins only. The CSRF check in front of
// /api covers the changes. A pairing code is only ever in the response
// that makes it.
export function deviceRoutes(db: Database): Router {
  const router = Router();
  router.use("/devices", requireAdmin());

  router.get("/devices", async (_req, res) => {
    sendValid(res, DeviceList, await listDevices(db));
  });

  router.post("/devices", async (req, res) => {
    const add = parseBody(AddDeviceRequest, req.body);
    const added = await addDevice(db, add, staffOf(res).email);
    sendValid(res, DevicePairingCode, added, 201);
  });

  router.patch("/devices/:id", async (req, res) => {
    const id = pathId(req, NO_DEVICE);
    const { name } = parseBody(RenameDeviceRequest, req.body);
    sendValid(
      res,
      Device,
      await renameDevice(db, id, name, staffOf(res).email),
    );
  });

  router.post("/devices/:id/pair-again", async (req, res) => {
    const id = pathId(req, NO_DEVICE);
    const paired = await pairDeviceAgain(db, id, staffOf(res).email);
    sendValid(res, DevicePairingCode, paired);
  });

  router.post("/devices/:id/unpair", async (req, res) => {
    const id = pathId(req, NO_DEVICE);
    sendValid(res, Device, await unpairDevice(db, id, staffOf(res).email));
  });

  router.delete("/devices/:id", async (req, res) => {
    await deleteDevice(db, pathId(req, NO_DEVICE), staffOf(res).email);
    res.status(204).end();
  });

  return router;
}
