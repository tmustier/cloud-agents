import { audio } from "./audio";
import type { AgentFeature } from "./feature";
import { feedback } from "./feedback";
import { pageUse } from "./page-use";

/** The features cloud-agents comes with, in the order their tools are offered. */
export const STANDARD: ReadonlyArray<AgentFeature> = [feedback, audio, pageUse];
