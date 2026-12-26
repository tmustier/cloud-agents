/** What a scheduled job is, and when it runs. Pure, so the CLI and tests can use it. */
import { normalizeAllowedDomains } from "./egress-policy";
import { isJsonObject } from "./parse";

export type JobSchedule =
  | { everyMinutes: number; offsetMinutes: number }
  /** Local wall-clock time; `weekday` is 0 for Sunday. */
  | { at: string; timeZone: string; weekday?: number };

/**
 * A credential the job's egress adds to requests for one HTTPS host. The container never holds it.
 * `s3` signs the request again with the stored key, given as `<access key id>:<secret>`.
 * `chatgpt` sends a stored ChatGPT sign-in, which Control renews, with its account.
 */
export type JobCredential = {
  host: string;
  /** Requests outside this path are refused, such as `/owner/repo.git/` or `/bucket/`. */
  pathPrefix: string;
  auth: "basic-token" | "bearer" | "s3" | "chatgpt";
  /** The provider name it is stored under in Control. */
  credential: string;
};

export type JobSize = { vcpu: number; memoryMib: number; diskMb: number };

export type JobSpec = {
  name: string;
  /**
   * Run by bash, in an empty container unless `keepDisk` is set. A run Cloudflare cuts short is tried again once, so it
   * must be safe to repeat. To be run again later, such as after a usage limit resets, an enabled job's command saves
   * its progress outside the container, writes the time in Unix milliseconds to the file `JOB_RETRY_AT_MS_FILE` names,
   * and exits with 79.
   */
  command: string;
  schedule: JobSchedule;
  enabled: boolean;
  size: JobSize;
  /** A run is stopped after this long. */
  maxMinutes: number;
  /** No run starts once this month's runs have taken this long together. */
  maxHoursPerMonth: number;
  env: Record<string, string>;
  allowedDomains: Array<string>;
  credentials: Array<JobCredential>;
  /** A file the job leaves for new sandboxes to load as their knowledge base. */
  knowledgeBase?: string;
  /**
   * Start each run with the disk the last successful one left. The disk is empty again after a failed run, a week,
   * a new image or a snapshot Cloudflare no longer has, so the command has to work with either.
   */
  keepDisk?: boolean;
};

export const JOB_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// Cloudflare's largest instance.
const LARGEST: JobSize = { vcpu: 4, memoryMib: 12_288, diskMb: 20_000 };

/** Reads a job from untrusted JSON. Throws an Error saying what is wrong. */
export function parseJobSpec(name: string, value: unknown): JobSpec {
  if (!JOB_NAME.test(name)) {
    throw new Error("a job name has lowercase letters, digits and hyphens");
  }
  if (!isJsonObject(value)) {
    throw new Error("a job is a JSON object");
  }
  const command = value["command"];
  if (typeof command !== "string" || command.trim() === "") {
    throw new Error("command is required");
  }
  const domains = value["allowedDomains"];
  if (!Array.isArray(domains) || !domains.every((domain) => typeof domain === "string")) {
    throw new Error("allowedDomains must be an array of domain strings");
  }
  const size = isJsonObject(value["size"]) ? value["size"] : {};
  const spec: JobSpec = {
    name,
    command,
    schedule: parseSchedule(value["schedule"]),
    enabled: value["enabled"] === true,
    size: {
      vcpu: within(size["vcpu"], "size.vcpu", LARGEST.vcpu),
      memoryMib: within(size["memoryMib"], "size.memoryMib", LARGEST.memoryMib),
      diskMb: within(size["diskMb"], "size.diskMb", LARGEST.diskMb),
    },
    maxMinutes: within(value["maxMinutes"], "maxMinutes", 24 * 60),
    maxHoursPerMonth: within(value["maxHoursPerMonth"], "maxHoursPerMonth", 31 * 24),
    env: parseEnv(value["env"]),
    allowedDomains: normalizeAllowedDomains(domains),
    credentials: parseCredentials(value["credentials"]),
  };
  const knowledgeBase = value["knowledgeBase"];
  if (knowledgeBase !== undefined) {
    if (typeof knowledgeBase !== "string" || !knowledgeBase.startsWith("/")) {
      throw new Error("knowledgeBase must be an absolute path");
    }
    spec.knowledgeBase = knowledgeBase;
  }
  const keepDisk = value["keepDisk"];
  if (keepDisk !== undefined) {
    if (typeof keepDisk !== "boolean") {
      throw new Error("keepDisk must be true or false");
    }
    spec.keepDisk = keepDisk;
  }
  return spec;
}

export function within(value: unknown, name: string, most: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > most) {
    throw new Error(`${name} must be a whole number from 1 to ${most}`);
  }
  return value;
}

export function parseSchedule(value: unknown): JobSchedule {
  if (!isJsonObject(value)) {
    throw new Error("schedule is required");
  }
  if (value["everyMinutes"] !== undefined) {
    const everyMinutes = within(value["everyMinutes"], "schedule.everyMinutes", 7 * 24 * 60);
    const offset = value["offsetMinutes"] ?? 0;
    if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
      throw new Error("schedule.offsetMinutes must be a whole number");
    }
    return { everyMinutes, offsetMinutes: offset % everyMinutes };
  }
  const { at, timeZone, weekday } = value;
  if (typeof at !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) {
    throw new Error("schedule needs everyMinutes, or at as HH:MM");
  }
  if (typeof timeZone !== "string") {
    throw new Error("schedule.timeZone is required with at");
  }
  // Throws a RangeError for a zone that does not exist.
  wallClock(0, timeZone);
  if (weekday === undefined) {
    return { at, timeZone };
  }
  if (typeof weekday !== "number" || !Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    throw new Error("schedule.weekday must be from 0 (Sunday) to 6");
  }
  return { at, timeZone, weekday };
}

function parseEnv(value: unknown): JobSpec["env"] {
  const env: JobSpec["env"] = {};
  for (const [key, text] of Object.entries(isJsonObject(value) ? value : {})) {
    if (typeof text !== "string" || !/^[A-Z_][A-Z0-9_]*$/.test(key)) {
      throw new Error(`env.${key} must be a string with an upper-case name`);
    }
    env[key] = text;
  }
  return env;
}

function parseCredentials(value: unknown): Array<JobCredential> {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error("credentials must be an array");
  }
  return value.map((entry): JobCredential => {
    if (!isJsonObject(entry)) {
      throw new Error("a credential is an object");
    }
    const { host, pathPrefix, auth, credential } = entry;
    if (
      typeof host !== "string" ||
      typeof pathPrefix !== "string" ||
      !/^\/(.*\/)?$/.test(pathPrefix) ||
      typeof credential !== "string" ||
      (auth !== "basic-token" && auth !== "bearer" && auth !== "s3" && auth !== "chatgpt")
    ) {
      throw new Error("a credential needs host, pathPrefix (/…/), auth and credential");
    }
    return { host: host.toLowerCase(), pathPrefix, auth, credential };
  });
}

/** The ChatGPT account an access token is for, or undefined if it is not a ChatGPT token. */
export function chatgptAccount(accessToken: string): string | undefined {
  const payload = accessToken.split(".")[1];
  if (payload === undefined) {
    return undefined;
  }
  try {
    const claims: unknown = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/")));
    const auth = isJsonObject(claims) ? claims["https://api.openai.com/auth"] : undefined;
    const account = isJsonObject(auth) ? auth["chatgpt_account_id"] : undefined;
    return typeof account === "string" && account !== "" ? account : undefined;
  } catch {
    return undefined;
  }
}

/** Whether every server reads `path` as the same folders: a decoded slash, dot or percent sign could make it another. */
export function isUnambiguous(path: string): boolean {
  try {
    return path.split("/").every((part) => {
      const name = decodeURIComponent(part);
      return !/[/\\%\p{Cc}]/u.test(name) && !/^\.\.?(?:;|$)/.test(name);
    });
  } catch {
    return false;
  }
}

/** Whether `path` is the folder `prefix` or lies under it. Everything is under the root, however servers read it. */
export function isUnderPrefix(path: string, prefix: string): boolean {
  return prefix === "/" || (`${path}/`.startsWith(prefix) && isUnambiguous(path));
}

const LAST_RETRY = Date.parse("9999-12-31T23:59:59.999Z");
/** Allow a trailing newline and read one more byte to detect an oversized marker. */
export const RETRY_READ_BYTES = String(LAST_RETRY).length + 2;

/** The retry must be a decimal Unix timestamp in milliseconds after the command started. */
export function retryTime(marker: string, startedAt: number): number | undefined {
  if (!/^[1-9]\d*\n?$/.test(marker)) {
    return undefined;
  }
  const at = Number(marker);
  return at > startedAt && at <= LAST_RETRY ? at : undefined;
}

/** The first time after `after` that the job is due. */
export function nextRun(schedule: JobSchedule, after: number): number {
  if ("everyMinutes" in schedule) {
    const every = schedule.everyMinutes * MINUTE_MS;
    const offset = schedule.offsetMinutes * MINUTE_MS;
    return (Math.floor((after - offset) / every) + 1) * every + offset;
  }
  const { at, timeZone, weekday } = schedule;
  const today = wallClock(after, timeZone);
  const midnight = today - (today % DAY_MS);
  const [hours = 0, minutes = 0] = at.split(":").map(Number);
  for (let day = 0; day <= 8; day++) {
    const wall = midnight + day * DAY_MS + (hours * 60 + minutes) * MINUTE_MS;
    const due = instantOf(wall, timeZone);
    if (due > after && (weekday === undefined || new Date(wall).getUTCDay() === weekday)) {
      return due;
    }
  }
  throw new Error("no next run found");
}

/** The wall clock in `timeZone` at `instant`, written as if it were UTC. */
function wallClock(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(
    read("year"),
    read("month") - 1,
    read("day"),
    read("hour"),
    read("minute"),
    read("second"),
  );
}

export function instantOf(wall: number, timeZone: string): number {
  const guess = wall - (wallClock(wall, timeZone) - wall);
  // The offset at the guess is the right one, unless the clocks change in between.
  return wall - (wallClock(guess, timeZone) - guess);
}

export function monthOf(instant: number): string {
  return new Date(instant).toISOString().slice(0, 7);
}
