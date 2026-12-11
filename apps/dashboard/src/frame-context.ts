import type { Me } from "@nextreception/contract";
import { useOutletContext } from "react-router";
import type { ApiResult } from "./api.js";

// What the frame (Frame.tsx) hands every page: who is signed in, once
// fetched.
export interface FrameContext {
  me: ApiResult<Me> | "loading";
}

export const useFrame = () => useOutletContext<FrameContext>();

// Whether the signed-in person is an admin, false until that's known.
export const isAdmin = ({ me }: FrameContext): boolean =>
  me !== "loading" && me.state === "ok" && me.data.isAdmin;
