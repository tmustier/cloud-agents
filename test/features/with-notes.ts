import { STANDARD } from "../../src/features/standard.ts";
import { notes } from "./notes.ts";

/** A deployment's own list: what cloud-agents comes with, and one feature of its own. */
export const FEATURES = [...STANDARD, notes];
