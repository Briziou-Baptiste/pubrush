"use client";

import { useEffect } from "react";
import { forgetLegacyCredentials } from "@/lib/webSession";

export default function LegacyWebSessionCleanup() {
  useEffect(forgetLegacyCredentials, []);
  return null;
}
