"use client";

import { useEffect } from "react";

export default function ClientRuntime() {
  useEffect(() => { void import("./runtime"); }, []);
  return null;
}
