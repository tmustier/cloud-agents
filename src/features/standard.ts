import { audio } from "./audio";
import type { AgentFeature } from "./feature";
import { feedback } from "./feedback";

/** The features cloud-agents comes with, in the order their tools are offered. */
export const STANDARD: ReadonlyArray<AgentFeature> = [feedback, audio];
