import { audio } from "./audio";
import type { AgentFeature } from "./feature";
import { feedback } from "./feedback";
import { pageUse } from "./page-use";
import { trackRecord } from "./track-record";

export const STANDARD: ReadonlyArray<AgentFeature> = [feedback, audio, pageUse, trackRecord];
