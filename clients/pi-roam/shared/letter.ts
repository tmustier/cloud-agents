export const HEAD: ReadonlyArray<readonly [key: string, name: string]> = [
	["from", "From"],
	["to", "To"],
	["cc", "Cc"],
	["bcc", "Bcc"],
	["subject", "Subject"],
	["attachments", "Attached"],
];
/** Text as it is, people by their addresses, and anything else as JSON. */
export function words(value: unknown): string {
	if (typeof value === "string") {
		return value;
	}
	if (Array.isArray(value) && value.every((one) => typeof one === "string" || isPerson(one))) {
		return value.map((one) => (typeof one === "string" ? one : person(one))).join(", ");
	}
	if (isPerson(value)) {
		return person(value);
	}
	return typeof value === "object" && value !== null ? JSON.stringify(value, null, 2) : String(value);
}

const isPerson = (value: unknown): value is { name?: unknown; email: string } =>
	typeof value === "object" && value !== null && "email" in value && typeof value.email === "string";

function person(value: unknown): string {
	if (!isPerson(value)) {
		return "";
	}
	const { name, email } = value;
	return typeof name === "string" && name !== "" && name !== email ? `${name} <${String(email)}>` : String(email);
}

const ENTITIES = new Map([
	["amp", "&"],
	["lt", "<"],
	["gt", ">"],
	["quot", '"'],
	["nbsp", " "],
	["rsquo", "’"],
	["lsquo", "‘"],
	["rdquo", "”"],
	["ldquo", "“"],
	["ndash", "–"],
	["mdash", "—"],
	["hellip", "…"],
	["bull", "•"],
	["euro", "€"],
	["pound", "£"],
]);

function entity(whole: string, name: string): string {
	const [, hex, decimal] = /^#(?:x([\da-f]+)|(\d+))$/i.exec(name) ?? [];
	const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
	return code > 0 && code <= 0x10_ff_ff ? String.fromCodePoint(code) : (ENTITIES.get(name) ?? whole);
}

const bare = (link: string) =>
	link
		.trim()
		.replace(/^(?:https?:\/\/|mailto:|tel:)/i, "")
		.replace(/\/$/, "")
		.toLowerCase();

/** A tag, but not an address in angle brackets. */
const TAG = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?\/?>/i;

/** The text of an HTML letter, with where its links lead and any embedded image URLs. Text that holds no HTML stays as it is. */
export function plain(html: string): string {
	if (!TAG.test(html)) {
		return html;
	}
	return html
		.replaceAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
		.replaceAll(
			/<a\b[^>]*?(?<![-\w:])href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi,
			(
				_link,
				quoted: string | undefined,
				single: string | undefined,
				unquoted: string | undefined,
				text: string,
			) => {
				const url = quoted ?? single ?? unquoted ?? "";
				return bare(text) === bare(url) ? text : `${text} (${url})`;
			},
		)
		.replaceAll(/<img\b[^>]*>/gi, (tag) => {
			const src = /(?<![-\w:])src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
			const url = src?.[1] ?? src?.[2] ?? src?.[3] ?? "";
			const alt = /(?<![-\w:])alt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
			const label = (alt?.[1] ?? alt?.[2] ?? alt?.[3] ?? "").trim() || "Image";
			return url === "" ? `[${label}]` : `[${label}: ${url}]`;
		})
		.replaceAll(/<li\b[^>]*>/gi, "• ")
		.replaceAll(/<br\s*\/?>\s*(?=<\/(?:p|div|li)>)/gi, "")
		.replaceAll(/<\/p>/gi, "\n\n")
		.replaceAll(/<br\s*\/?>|<\/(?:div|li|h\d|tr|blockquote)>/gi, "\n")
		.replaceAll(new RegExp(TAG, "gi"), "")
		.replaceAll(/&(#?\w+);/g, entity)
		.replaceAll(/\n{3,}/g, "\n\n")
		.trim();
}
