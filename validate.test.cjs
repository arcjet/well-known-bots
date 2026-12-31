const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");

function fixture(t, changes = {}) {
  const directory = mkdtempSync(join(tmpdir(), "bot-validator-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = join(directory, "validate.ts");
  const file = join(directory, "well-known-bots.json");
  const schemaFile = join(directory, "well-known-bots.schema.json");
  copyFileSync(join(__dirname, "validate.ts"), script);
  copyFileSync(join(__dirname, "well-known-bots.schema.json"), schemaFile);
  const bots = [{
    id: "test-bot",
    categories: ["monitor"],
    pattern: { accepted: ["TestBot"], forbidden: ["Preview"] },
    verification: [],
    instances: { accepted: ["TestBot/1"], rejected: ["TestBot Preview"] },
    ...changes,
  }];
  writeFileSync(file, JSON.stringify(bots, null, 2) + "\n");
  return {
    file,
    schemaFile,
    bots,
    run: (mode) => spawnSync(process.execPath, [script, mode], {
      cwd: tmpdir(),
      encoding: "utf8",
    }),
  };
}

test("check mode validates patterns without modifying the data", (t) => {
  const data = fixture(t);
  const original = readFileSync(data.file, "utf8");
  const result = data.run("--check");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(data.file, "utf8"), original);
});

test("check mode rejects pattern and verification errors", (t) => {
  for (const changes of [
    { instances: { accepted: ["OtherBot"], rejected: [] } },
    { instances: { accepted: [], rejected: ["TestBot/1"] } },
    { pattern: { accepted: ["["], forbidden: [] } },
    { verification: [null] },
    { verification: [{ type: "cidr", sources: [null] }] },
  ]) {
    const result = fixture(t, changes).run("--check");
    assert.equal(result.status, 1, result.stderr);
    assert.notEqual(result.stderr, "");
  }
});

test("check mode accepts a SAIL source that names a service", (t) => {
  const result = fixture(t, {
    verification: [{
      type: "cidr",
      sources: [{
        type: "http-sail",
        url: "https://claude.com/.well-known/sail",
        service: "Claude-Agent",
      }],
    }],
  }).run("--check");
  assert.equal(result.status, 0, result.stderr);
});

test("check mode rejects a SAIL source without a string service", (t) => {
  for (const service of [undefined, "", 1, null, ["Claude-Agent"]]) {
    const source = { type: "http-sail", url: "https://claude.com/.well-known/sail" };
    if (service !== undefined) source.service = service;
    const result = fixture(t, {
      verification: [{ type: "cidr", sources: [source] }],
    }).run("--check");
    assert.equal(result.status, 1, `${JSON.stringify(service)}: ${result.stderr}`);
    assert.match(result.stderr, /service/);
  }
});

test("check mode reports a missing Web Bot Auth schema pattern", (t) => {
  for (const pattern of [undefined, null, ""]) {
    const data = fixture(t);
    const schema = JSON.parse(readFileSync(data.schemaFile, "utf8"));
    schema.$defs.webBotAuthVerification.properties.directory.pattern = pattern;
    writeFileSync(data.schemaFile, JSON.stringify(schema));
    const result = data.run("--check");
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Missing Web Bot Auth directory pattern in well-known-bots\.schema\.json/);
  }
});

test("check mode accepts a registrable domain operator", (t) => {
  for (const operator of ["openai.com", "perplexity.ai", "sbintuitions.co.jp", "9bot.com.br", "xn--p1ai.xn--p1ai"]) {
    const result = fixture(t, { operator }).run("--check");
    assert.equal(result.status, 0, `${operator}: ${result.stderr}`);
  }
});

test("check mode rejects malformed operators", (t) => {
  for (const operator of [
    "", "openai", "OpenAI.com", "https://openai.com", "openai.com/", "openai.com/bot",
    "openai.com:443", "openai.com.", ".openai.com", "www.openai.com", "open_ai.com",
    "-openai.com", "openai-.com", "openai.123", " openai.com", "openai.com\n",
    "user@openai.com", `${"a".repeat(64)}.com`, `${"a.".repeat(126)}com`, 1, null, ["openai.com"],
  ]) {
    const result = fixture(t, { operator }).run("--check");
    assert.equal(result.status, 1, `${JSON.stringify(operator)}: ${result.stderr}`);
    if (typeof operator === "string") {
      assert.match(result.stderr, /`operator` must be a lowercase registrable domain/);
    }
  }
});

test("check mode reports a missing registrable domain schema pattern", (t) => {
  const data = fixture(t);
  const schema = JSON.parse(readFileSync(data.schemaFile, "utf8"));
  delete schema.$defs.registrableDomain.pattern;
  writeFileSync(data.schemaFile, JSON.stringify(schema));
  const result = data.run("--check");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Missing registrable domain pattern or maxLength in well-known-bots\.schema\.json/);
});

test("check mode accepts a signature-only bot with a canonical directory", (t) => {
  const result = fixture(t, {
    pattern: { accepted: [], forbidden: [] },
    verification: [{
      type: "web-bot-auth",
      directory: "https://chatgpt.com/.well-known/http-message-signatures-directory",
    }],
    instances: undefined,
  }).run("--check");
  assert.equal(result.status, 0, result.stderr);
});

test("check mode rejects duplicate bot IDs", (t) => {
  const data = fixture(t);
  data.bots.push({ ...data.bots[0] });
  writeFileSync(data.file, JSON.stringify(data.bots, null, 2) + "\n");
  const result = data.run("--check");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Duplicate bot id: test-bot/);
});

test("check mode rejects a signing origin assigned to two bots", (t) => {
  const directory = "https://example.com/.well-known/http-message-signatures-directory";
  const data = fixture(t, { verification: [{ type: "web-bot-auth", directory }] });
  data.bots.push({ ...data.bots[0], id: "other-bot" });
  writeFileSync(data.file, JSON.stringify(data.bots, null, 2) + "\n");
  const result = data.run("--check");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Web Bot Auth signing origin is already assigned to a bot: https:\/\/example\.com test-bot other-bot/);
});

test("check mode rejects an accepted instance that matches multiple bots", (t) => {
  const data = fixture(t);
  data.bots.push({
    id: "overlap-bot",
    categories: ["monitor"],
    pattern: { accepted: ["TestBot\\/"], forbidden: [] },
    verification: [],
    instances: { accepted: ["TestBot/1", "TestBot/2"], rejected: [] },
  });
  data.bots[0].instances.accepted.push("TestBot/2");
  writeFileSync(data.file, JSON.stringify(data.bots, null, 2) + "\n");
  const result = data.run("--check");
  assert.equal(result.status, 1, result.stderr);
  assert.match(
    result.stderr,
    /Accepted instance matches multiple bots \(each User-Agent must map to one id\): TestBot\/1/,
  );
  assert.match(
    result.stderr,
    /Accepted instance matches multiple bots \(each User-Agent must map to one id\): TestBot\/2/,
  );
  assert.match(result.stderr, /overlap-bot/);
  assert.match(result.stderr, /test-bot/);
});

test("check mode rejects empty User-Agent patterns without Web Bot Auth", (t) => {
  for (const changes of [
    { pattern: { accepted: [], forbidden: [] } },
    {
      pattern: { accepted: [], forbidden: ["TestBot"] },
      verification: [{
        type: "web-bot-auth",
        directory: "https://chatgpt.com/.well-known/http-message-signatures-directory",
      }],
    },
  ]) {
    const result = fixture(t, changes).run("--check");
    assert.equal(result.status, 1, result.stderr);
  }
});

test("check mode accepts a botnet with no User-Agent pattern and no verification", (t) => {
  const result = fixture(t, {
    categories: ["botnet"],
    pattern: { accepted: [], forbidden: [] },
    verification: [],
    instances: undefined,
  }).run("--check");
  assert.equal(result.status, 0, result.stderr);
});

test("check mode rejects a botnet that claims verification or a forbidden pattern", (t) => {
  for (const changes of [
    // A User-Agent pattern does not exempt a botnet from its shape.
    { pattern: { accepted: ["TestBot"], forbidden: [] } },
    {
      pattern: { accepted: ["TestBot"], forbidden: [] },
      instances: { accepted: ["TestBot/1"], rejected: [] },
    },
    {
      // IP reputation names a botnet; nothing verifies it.
      verification: [{
        type: "web-bot-auth",
        directory: "https://chatgpt.com/.well-known/http-message-signatures-directory",
      }],
    },
    { pattern: { accepted: [], forbidden: ["TestBot"] } },
    { instances: { accepted: [], rejected: [] } },
  ]) {
    const result = fixture(t, {
      categories: ["botnet"],
      pattern: { accepted: [], forbidden: [] },
      verification: [],
      instances: undefined,
      ...changes,
    }).run("--check");
    assert.equal(result.status, 1, result.stderr);
  }
});

test("check mode accepts a browser-marker ai-agent with no User-Agent pattern and no verification", (t) => {
  const result = fixture(t, {
    categories: ["ai", "ai-agent"],
    pattern: { accepted: [], forbidden: [] },
    verification: [],
    instances: undefined,
  }).run("--check");
  assert.equal(result.status, 0, result.stderr);
});

test("check mode rejects a patternless ai-agent with forbidden patterns, non-signature verification, or instances", (t) => {
  for (const changes of [
    { pattern: { accepted: [], forbidden: ["TestBot"] } },
    { verification: [{ type: "ip", ips: ["192.0.2.1"] }] },
    { instances: { accepted: [], rejected: [] } },
  ]) {
    const result = fixture(t, {
      categories: ["ai", "ai-agent"],
      pattern: { accepted: [], forbidden: [] },
      verification: [],
      instances: undefined,
      ...changes,
    }).run("--check");
    assert.equal(result.status, 1, `${JSON.stringify(changes)}: ${result.stderr}`);
  }
});

test("check mode rejects User-Agent instances for signature-only bots", (t) => {
  for (const instances of [
    { accepted: ["AnyBot/1"], rejected: [] },
    { accepted: [], rejected: [] },
  ]) {
    const result = fixture(t, {
      pattern: { accepted: [], forbidden: [] },
      verification: [{
        type: "web-bot-auth",
        directory: "https://chatgpt.com/.well-known/http-message-signatures-directory",
      }],
      instances,
    }).run("--check");
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /cannot have User-Agent instances/);
  }
});

test("check mode rejects unsafe Web Bot Auth directory URLs", (t) => {
  for (const directory of [
    "http://chatgpt.com/.well-known/http-message-signatures-directory",
    "https://user@chatgpt.com/.well-known/http-message-signatures-directory",
    "https://chatgpt.com:443/.well-known/http-message-signatures-directory",
    "https://chatgpt.com:8443/.well-known/http-message-signatures-directory",
    "https://127.0.0.1/.well-known/http-message-signatures-directory",
    "https://0177.0.0.1/.well-known/http-message-signatures-directory",
    "https://2130706433/.well-known/http-message-signatures-directory",
    "https://[::1]/.well-known/http-message-signatures-directory",
    "https://localhost/.well-known/http-message-signatures-directory",
    "https://chatgpt.com./.well-known/http-message-signatures-directory",
    "https://ChatGPT.com/.well-known/http-message-signatures-directory",
    "https://chatgpt.123/.well-known/http-message-signatures-directory",
    "https://chatgpt.com/.well-known/http-message-signatures-directory?key=1",
    "https://chatgpt.com/other",
  ]) {
    const result = fixture(t, {
      verification: [{ type: "web-bot-auth", directory }],
    }).run("--check");
    assert.equal(result.status, 1, `${directory}: ${result.stderr}`);
  }
});

test("generate mode normalizes formatting and preserves bot definitions", (t) => {
  const data = fixture(t);
  writeFileSync(data.file, JSON.stringify(data.bots));
  assert.equal(data.run("--check").status, 1);
  const result = data.run("--generate");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(data.file, "utf8"), JSON.stringify(data.bots, null, 2) + "\n");
  assert.equal(data.run("--check").status, 0);
});

const clientId = "https://muse.ai/poppy/agent.json";

test("check mode accepts a signature-only bot with a Poppy client_id", (t) => {
  const result = fixture(t, {
    pattern: { accepted: [], forbidden: [] },
    verification: [{ type: "poppy", client_id: clientId }],
    instances: undefined,
  }).run("--check");
  assert.equal(result.status, 0, result.stderr);
});

test("check mode rejects a Poppy client_id assigned to two bots", (t) => {
  const data = fixture(t, { verification: [{ type: "poppy", client_id: clientId }] });
  data.bots.push({ ...data.bots[0], id: "other-bot" });
  writeFileSync(data.file, JSON.stringify(data.bots, null, 2) + "\n");
  const result = data.run("--check");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Poppy client_id is already assigned to a bot/);
});

test("check mode rejects non-canonical Poppy client_ids", (t) => {
  for (const verify of [
    { type: "poppy", client_id: "http://muse.ai/poppy/agent.json" },
    { type: "poppy", client_id: "https://muse.ai" },
    { type: "poppy", client_id: "https://muse.ai/" },
    { type: "poppy", client_id: "https://Muse.ai/poppy/agent.json" },
    { type: "poppy", client_id: "https://muse.ai:443/poppy/agent.json" },
    { type: "poppy", client_id: "https://user@muse.ai/poppy/agent.json" },
    { type: "poppy", client_id: "https://127.0.0.1/poppy/agent.json" },
    { type: "poppy", client_id: "https://localhost/poppy/agent.json" },
    { type: "poppy", client_id: "https://muse.ai/poppy/agent.json?v=1" },
    { type: "poppy", client_id: "https://muse.ai/poppy/agent.json#x" },
    { type: "poppy", client_id: "https://muse.ai/poppy/../agent.json" },
    { type: "poppy", client_id: "https://muse.ai/poppy/./agent.json" },
    { type: "poppy", client_id: clientId, jwks_uri: "https://muse.ai/poppy/jwks.json" },
    { type: "poppy" },
  ]) {
    const result = fixture(t, { verification: [verify] }).run("--check");
    assert.equal(result.status, 1, `${JSON.stringify(verify)}: ${result.stderr}`);
  }
});

test("check mode reports a missing Poppy schema pattern", (t) => {
  const data = fixture(t);
  const schema = JSON.parse(readFileSync(data.schemaFile, "utf8"));
  delete schema.$defs.poppyVerification.properties.client_id.pattern;
  writeFileSync(data.schemaFile, JSON.stringify(schema));
  const result = data.run("--check");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Missing Poppy client_id pattern in well-known-bots\.schema\.json/);
});
