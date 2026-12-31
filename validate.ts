/**
 * This file is used for checking and updating the format of the JSON file.
 *
 * You can check the format via `node validate.ts --check` and regenerate the
 * file with the correct formatting using `node validate.ts --generate`.
 *
 * The formatting logic uses `JSON.stringify` with 2 spaces, which will keep
 * separating commas on the same line as any closing character. This technique
 * was chosen for simplicity and to align with common default JSON formatters,
 * such as VSCode.
 */

import * as fs from "node:fs";
import * as path from "node:path";

const jsonFilePath = path.join(import.meta.dirname, "well-known-bots.json");

const original = fs.readFileSync(jsonFilePath, "utf-8");

const data: unknown = JSON.parse(original);
const updated = JSON.stringify(data, null, 2) + '\n';
const schema = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "well-known-bots.schema.json"), "utf-8")) as {
    $defs?: {
        webBotAuthVerification?: { properties?: { directory?: { pattern?: unknown } } };
        poppyVerification?: { properties?: { client_id?: { pattern?: unknown } } };
        registrableDomain?: { pattern?: unknown; maxLength?: unknown };
    };
};
const directoryPattern = schema?.$defs?.webBotAuthVerification?.properties?.directory?.pattern;
if (typeof directoryPattern !== "string" || directoryPattern.length === 0) {
    throw new Error("Missing Web Bot Auth directory pattern in well-known-bots.schema.json");
}
const WEB_BOT_AUTH_DIRECTORY = new RegExp(directoryPattern);
const clientIdPattern = schema?.$defs?.poppyVerification?.properties?.client_id?.pattern;
if (typeof clientIdPattern !== "string" || clientIdPattern.length === 0) {
    throw new Error("Missing Poppy client_id pattern in well-known-bots.schema.json");
}
const POPPY_CLIENT_ID = new RegExp(clientIdPattern);
const operatorPattern = schema?.$defs?.registrableDomain?.pattern;
const operatorMaxLength = schema?.$defs?.registrableDomain?.maxLength;
if (typeof operatorPattern !== "string" || operatorPattern.length === 0 || typeof operatorMaxLength !== "number") {
    throw new Error("Missing registrable domain pattern or maxLength in well-known-bots.schema.json");
}
const REGISTRABLE_DOMAIN = new RegExp(operatorPattern);

function isArray(value: unknown): value is unknown[] {
    return Array.isArray(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !isArray(value);
}

function validatePatterns(patterns: unknown[], kind: "accepted" | "forbidden", item: unknown): asserts patterns is string[] {
    for (const pat of patterns) {
        if (typeof pat !== "string") {
            console.error(`Pattern (${kind}) entry was not a string:`, item, pat);
            process.exit(1);
        }
    }
}

function validateJsonSelector(selector: string, item: unknown, verify: unknown, source: unknown): void {
    if (selector.includes('\\"')) {
        console.error("JSON selector contains escaped quotes; use JSON string escaping only:", item, verify, source);
        process.exit(1);
    }
}

function isWebBotAuthDirectory(value: unknown): value is string {
    return isCanonicalHttpsUrl(value, WEB_BOT_AUTH_DIRECTORY);
}

function isPoppyClientId(value: unknown): value is string {
    return isCanonicalHttpsUrl(value, POPPY_CLIENT_ID);
}

function isCanonicalHttpsUrl(value: unknown, pattern: RegExp): value is string {
    if (typeof value !== "string" || !pattern.test(value)) return false;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    return url.protocol === "https:" && url.port === "" &&
        url.username === "" && url.password === "" && value === url.href;
}

if (process.argv[2] === "--generate") {
    fs.writeFileSync(jsonFilePath, updated);
    process.exit(0);
} else if (process.argv[2] === "--check") {
    if (updated !== original) {
        console.error("JSON file format is wrong. Run `node validate.ts --generate` to update.");
        console.error("Format must be 2 spaces, with newlines for objects and arrays, and separating commas on the line with the previous closing character.");
        process.exit(1);
    }

    if (!isArray(data)) {
        console.error("Bot definitions must be an array:", data);
        process.exit(1);
    }
    const ids = new Set<string>();
    const signingOrigins = new Map<string, string>();
    const clientIds = new Map<string, string>();
    for (const item of data) {
        if (!isRecord(item)) {
            console.error("Bot entry must be an object:", item);
            process.exit(1);
        }
        if (typeof item.id !== "string") {
            console.error("Item is missing required `id` string field:", item);
            process.exit(1);
        }
        if (ids.has(item.id)) {
            console.error("Duplicate bot id:", item.id);
            process.exit(1);
        }
        ids.add(item.id);
        if (!isRecord(item.pattern)) {
            console.error("Item is missing required pattern object with accepted and forbidden arrays:", item);
            process.exit(1);
        }
        if (!isArray(item.pattern.accepted)) {
            console.error("Item pattern.accepted is missing or is not an array:", item);
            process.exit(1);
        }
        validatePatterns(item.pattern.accepted, "accepted", item);
        if (!isArray(item.pattern.forbidden)) {
            console.error("Item pattern.forbidden is missing or is not an array:", item);
            process.exit(1);
        }
        validatePatterns(item.pattern.forbidden, "forbidden", item);
        if (!isArray(item.categories)) {
            console.error("Item is missing required `categories` array field:", item);
            process.exit(1);
        }
        if (item.categories.length < 1) {
            console.error("The `categories` field must contain at least one:", item);
            process.exit(1);
        }
        // TODO: Validate urls are still accessible
        if (typeof item.url !== "undefined" && typeof item.url !== "string") {
            console.error("Item has wrong type specified for `url` string field:", item);
            process.exit(1);
        }
        if (typeof item.operator !== "undefined" &&
            (typeof item.operator !== "string" || item.operator.length > operatorMaxLength ||
                !REGISTRABLE_DOMAIN.test(item.operator))) {
            console.error("Item `operator` must be a lowercase registrable domain such as `example.com`:", item);
            process.exit(1);
        }
        if (!isArray(item.verification)) {
            console.error("Item is missing required `verification` array field:", item);
            process.exit(1);
        }
        // A botnet has no User-Agent: IP reputation data names it, and nothing
        // verifies it. A browser-marker AI agent drives a standard browser with
        // no distinct User-Agent and no cryptographic verification. Every other
        // bot without a pattern is signature-only.
        const isBotnet = item.categories.includes("botnet");
        const isAiAgent = item.categories.includes("ai-agent");
        if (isBotnet &&
            (item.pattern.accepted.length !== 0 ||
                item.pattern.forbidden.length !== 0 ||
                item.verification.length !== 0 ||
                typeof item.instances !== "undefined")) {
            console.error("A botnet has no User-Agent patterns, no instances and no verification:", item);
            process.exit(1);
        }
        const hasSignatureVerification = item.verification.some((verify) =>
            isRecord(verify) &&
            (verify.type === "web-bot-auth" || verify.type === "poppy"));
        if (item.pattern.accepted.length === 0 &&
            (item.pattern.forbidden.length !== 0 ||
                !(isBotnet
                    ? item.verification.length === 0
                    : hasSignatureVerification || (isAiAgent && item.verification.length === 0)))) {
            console.error("A bot without a User-Agent pattern needs Web Bot Auth or Poppy verification (or, for a botnet or browser-marker AI agent, no verification) and no forbidden patterns:", item);
            process.exit(1);
        }
        if (item.pattern.accepted.length === 0 && typeof item.instances !== "undefined") {
            console.error("A signature-only or patternless bot cannot have User-Agent instances:", item);
            process.exit(1);
        }
        for (const verify of item.verification) {
            if (!isRecord(verify)) {
                console.error("Verification entry must be an object:", item, verify);
                process.exit(1);
            }
            if (verify.type === "web-bot-auth") {
                if (!isWebBotAuthDirectory(verify.directory) || Object.keys(verify).length !== 2) {
                    console.error("Web Bot Auth directory must be a canonical HTTPS URL at the well-known path:", item, verify);
                    process.exit(1);
                }
                const origin = new URL(verify.directory).origin;
                const existingId = signingOrigins.get(origin);
                if (existingId !== undefined) {
                    console.error("Web Bot Auth signing origin is already assigned to a bot:", origin, existingId, item.id);
                    process.exit(1);
                }
                signingOrigins.set(origin, item.id);
            } else if (verify.type === "poppy") {
                if (!isPoppyClientId(verify.client_id) || Object.keys(verify).length !== 2) {
                    console.error("Poppy client_id must be a canonical HTTPS URL with a path and no query:", item, verify);
                    process.exit(1);
                }
                const existingId = clientIds.get(verify.client_id);
                if (existingId !== undefined) {
                    console.error("Poppy client_id is already assigned to a bot:", verify.client_id, existingId, item.id);
                    process.exit(1);
                }
                clientIds.set(verify.client_id, item.id);
            } else if (verify.type === "cidr") {
                if (!isArray(verify.sources)) {
                    console.error("Item cidr validation entry is missing required `sources` array field:", item, verify);
                    process.exit(1);
                }
                for (const source of verify.sources) {
                    if (!isRecord(source)) {
                        console.error("Verification source must be an object:", item, verify, source);
                        process.exit(1);
                    }
                    if (source.type !== "http-json" && source.type !== "http-csv" && source.type !== "http-text" && source.type !== "http-sail") {
                        console.error("Cidr source `type` must be a valid type (currently `http-json`, `http-csv`, `http-text`, and `http-sail` are supported)", item, verify, source);
                        process.exit(1);
                    }

                    if (typeof source.url !== "string") {
                        console.error("Cidr source `url` must be a string", item, verify, source);
                        process.exit(1);
                    }

                    if (source.type === "http-json") {
                        if (typeof source.selector !== "string") {
                            console.error("Cidr source `selector` must be a string for http-json type", item, verify, source);
                            process.exit(1);
                        }
                        validateJsonSelector(source.selector, item, verify, source);
                    }

                    if (source.type === "http-sail" && (typeof source.service !== "string" || source.service.length === 0)) {
                        console.error("Cidr source `service` must be a non-empty string for http-sail type", item, verify, source);
                        process.exit(1);
                    }
                }
            } else if (verify.type === "dns") {
                if (!isArray(verify.masks)) {
                    console.error("Item dns validation entry is missing required `masks` array field:", item, verify);
                    process.exit(1);
                }
                for (const mask of verify.masks) {
                    if (typeof mask !== "string") {
                        console.error("Mask was not a string:", item, verify, mask);
                        process.exit(1);
                    }
                }
            } else if (verify.type === "ip") {
                // IP verification can have either static IPs or sources
                if (verify.ips && verify.sources) {
                    console.error("Item IP validation cannot have both `ips` and `sources` fields:", item, verify);
                    process.exit(1);
                }
                
                if (verify.ips) {
                    // Static IP list
                    if (!isArray(verify.ips)) {
                        console.error("Item IP validation `ips` field must be an array:", item, verify);
                        process.exit(1);
                    }
                    for (const ip of verify.ips) {
                        if (typeof ip !== "string") {
                            console.error("IP entry in `ips` must be a string:", item, verify, ip);
                            process.exit(1);
                        }
                    }
                } else if (verify.sources) {
                    // Remote IP sources
                    if (!isArray(verify.sources)) {
                        console.error("Item IP validation entry is missing required `sources` array field:", item, verify);
                        process.exit(1);
                    }
                    for (const source of verify.sources) {
                        if (!isRecord(source)) {
                            console.error("Verification source must be an object:", item, verify, source);
                            process.exit(1);
                        }
                        if (source.type !== "http-json" && source.type !== "http-text") {
                            console.error("IP source `type` must be a valid type (`http-json` or `http-text` are supported)", item, verify, source);
                            process.exit(1);
                        }

                        if (typeof source.url !== "string") {
                            console.error("IP source `url` must be a string", item, verify, source);
                            process.exit(1);
                        }

                        if (source.type === "http-json") {
                            if (typeof source.selector !== "string") {
                                console.error("IP source `selector` must be a string for http-json type", item, verify, source);
                                process.exit(1);
                            }
                            validateJsonSelector(source.selector, item, verify, source);
                        }
                        // http-text sources don't need a selector
                    }
                } else {
                    console.error("Item IP validation entry must have either `ips` or `sources` field:", item, verify);
                    process.exit(1);
                }
            } else {
                console.error("Item validation entry is incorrect, only `ip`, `dns`, `cidr`, `web-bot-auth`, and `poppy` are supported:", item, verify);
                process.exit(1);
            }
        }
        if (typeof item.aliases !== "undefined") {
            if (!isArray(item.aliases)) {
                console.error("Item has wrong type specified for `aliases` array field:", item);
                process.exit(1);
            }
            for (const alias of item.aliases) {
                if (typeof alias !== "string") {
                    console.error("Alias was not a string:", item, alias);
                    process.exit(1);
                }
            }
        }
        // TODO: Check `addition_date` is defined properly
        // TODO: Check or remove `depends_on` field
        if (typeof item.instances !== "undefined") {
            if (!isRecord(item.instances)) {
                console.error(
                    "Item has wrong type specified for instances, it must be an object with accepted and rejected arrays:",
                    item
                );
                process.exit(1);
            }
            if (!isArray(item.instances.accepted)) {
                console.error("Item instances.accepted is missing or is not an array:", item);
                process.exit(1);
            }
            if (!isArray(item.instances.rejected)) {
                console.error("Item instances.rejected is missing or is not an array:", item);
                process.exit(1);
            }
            for (const instance of item.instances.accepted) {
                if (typeof instance !== "string") {
                    console.error("Instance was not a string:", item, instance);
                    process.exit(1);
                }
                for (const pat of item.pattern.accepted) {
                    let re;
                    try {
                        re = new RegExp(pat);
                    } catch (e) {
                        console.error("Invalid regex pattern in pattern.accepted:", pat, item);
                        process.exit(1);
                    }
                    if (!re.test(instance)) {
                        console.error("Instance in instances.accepted does not match the required accepted pattern:");
                        console.error(" pattern.accepted: ", pat);
                        console.error(" instance: ", instance);
                        process.exit(1);
                    }
                }
                for (const pat of item.pattern.forbidden) {
                    let re;
                    try {
                        re = new RegExp(pat);
                    } catch (e) {
                        console.error("Invalid regex pattern in pattern.forbidden:", pat, item);
                        process.exit(1);
                    }
                    if (re.test(instance)) {
                        console.error("Instance in instances.accepted should not match the forbidden pattern:");
                        console.error(" pattern.forbidden: ", pat);
                        console.error(" instance: ", instance);
                        process.exit(1);
                    }
                }
            }
            // We are testing that the instances would be accepted if not for the `forbidden` array.
            // This ensures that the forbidden regex works correctly and its not just failing
            // because it doesn't match the patterns in the `accepted` array.
            for (const instance of item.instances.rejected) {
                if (typeof instance !== "string") {
                    console.error("Rejected instance was not a string:", item, instance);
                    process.exit(1);
                }
                let matchesAllAccepted = true;
                for (const pat of item.pattern.accepted) {
                    let re;
                    try {
                        re = new RegExp(pat);
                    } catch (e) {
                        console.error("Invalid regex pattern in pattern.accepted:", pat, item);
                        process.exit(1);
                    }
                    if (!re.test(instance)) {
                        matchesAllAccepted = false;
                        break;
                    }
                }
                let matchesAnyForbidden = false;
                for (const pat of item.pattern.forbidden) {
                    let re;
                    try {
                        re = new RegExp(pat);
                    } catch (e) {
                        console.error("Invalid regex pattern in pattern.forbidden:", pat, item);
                        process.exit(1);
                    }
                    if (re.test(instance)) {
                        matchesAnyForbidden = true;
                        break;
                    }
                }
                // If the instance matches all accepted regexes and none of the forbidden,
                // then it qualifies as a match. This is not allowed for a rejected instance.
                if (matchesAllAccepted && !matchesAnyForbidden) {
                    console.error("Rejected instance in instances.rejected unexpectedly matches all accepted patterns and none of the forbidden patterns:");
                    console.error(" pattern.accepted: ", item.pattern.accepted);
                    console.error(" pattern.forbidden: ", item.pattern.forbidden);
                    console.error(" instance: ", instance);
                    process.exit(1);
                }
            }
        }
    }

    // An accepted instance must identify exactly one bot. Overlapping patterns cause
    // allow-list DENY when a sibling match is not allowlisted (see issue #70).
    type BotMatcher = { id: string; accepted: RegExp[]; forbidden: RegExp[] };
    const matchers: BotMatcher[] = [];
    for (const item of data) {
        if (!isRecord(item) || typeof item.id !== "string" || !isRecord(item.pattern)) {
            continue;
        }
        if (!isArray(item.pattern.accepted) || !isArray(item.pattern.forbidden)) {
            continue;
        }
        if (item.pattern.accepted.length === 0) {
            continue;
        }
        matchers.push({
            id: item.id,
            accepted: item.pattern.accepted.map((pat) => new RegExp(pat as string)),
            forbidden: item.pattern.forbidden.map((pat) => new RegExp(pat as string)),
        });
    }
    let collisionCount = 0;
    for (const item of data) {
        if (!isRecord(item) || typeof item.id !== "string" || !isRecord(item.instances)) {
            continue;
        }
        if (!isArray(item.instances.accepted)) {
            continue;
        }
        for (const instance of item.instances.accepted) {
            if (typeof instance !== "string") {
                continue;
            }
            const hits = matchers
                .filter((matcher) =>
                    matcher.accepted.every((re) => re.test(instance)) &&
                    !matcher.forbidden.some((re) => re.test(instance)))
                .map((matcher) => matcher.id);
            if (hits.length > 1) {
                collisionCount += 1;
                console.error(
                    "Accepted instance matches multiple bots (each User-Agent must map to one id):",
                    instance,
                    hits,
                );
            }
        }
    }
    if (collisionCount > 0) {
        process.exit(1);
    }
} else {
    console.error("Valid subcommands are `--generate` or `--check`")
    process.exit(1);
}
