"use client";
import { createContext } from "react";
import type { CustomIndicator } from "@/lib/indicators/custom-schema";
export const CustomIndicatorsContext = createContext<CustomIndicator[]>([]);
