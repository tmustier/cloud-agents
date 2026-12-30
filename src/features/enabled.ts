/**
 * The features of this deployment's agents. A deployment with a list of its own builds the Worker with
 * `CLOUD_AGENTS_FEATURES` set to a file that exports `FEATURES`, which then stands in for this one
 * (`docs/features.md`).
 */
export { STANDARD as FEATURES } from "./standard";
