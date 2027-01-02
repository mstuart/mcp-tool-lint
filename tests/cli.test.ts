import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const cliPath = join(process.cwd(), "dist", "cli.js");

const validTool = {
  description: "Retrieves a user record by unique identifier",
  inputSchema: {
    properties: {
      userId: { description: "The unique user identifier", type: "string" },
    },
    required: ["userId"],
    type: "object",
  },
  name: "get_user",
};

const invalidTool = {
  description: "bad",
  inputSchema: {
    properties: {
      id: { type: "string" },
    },
    type: "object",
  },
  name: "bad_tool",
};

function runCli(args: string[], input?: string) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd: process.cwd(),
    encoding: "utf-8",
    input,
  });
}

describe("CLI", () => {
  it("prints the version from package metadata", () => {
    const packageJson = JSON.parse(readFileSync("package.json", "utf-8")) as {
      version: string;
    };
    const result = runCli(["--version"]);

    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), packageJson.version);
  });

  it("reads tool definitions from stdin when path is -", () => {
    const result = runCli(["-"], JSON.stringify(validTool));

    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes("get_user"));
    assert.ok(result.stdout.includes("(0 issues)"));
  });

  it("writes the full JSON report when stdout is a pipe", () => {
    const tools = Array.from({ length: 1000 }, (_, index) => ({
      ...validTool,
      name: `get_${"record_".repeat(70)}${index}`,
    }));
    const result = runCli(["--json", "-"], JSON.stringify(tools));

    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout) as {
      results: Array<{ tool: string }>;
    };
    assert.equal(report.results.length, tools.length);
    assert.equal(report.results.at(-1)?.tool, tools.at(-1)?.name);
  });

  it("prints stable JSON output and preserves error exit semantics", () => {
    const result = runCli(
      ["--json", "-"],
      JSON.stringify([validTool, invalidTool])
    );

    assert.equal(result.status, 1);
    const output = JSON.parse(result.stdout) as {
      version: string;
      source: string;
      summary: {
        toolCount: number;
        issueCount: number;
        errorCount: number;
        warningCount: number;
        passed: boolean;
      };
      results: Array<{ tool: string; passed: boolean }>;
    };
    assert.deepEqual(Object.keys(output), [
      "results",
      "source",
      "summary",
      "version",
    ]);
    assert.equal(output.source, "stdin");
    assert.equal(output.summary.toolCount, 2);
    assert.equal(output.summary.passed, false);
    assert.ok(output.summary.errorCount >= 1);
    assert.deepEqual(
      output.results.map((lintResult) => lintResult.tool),
      ["get_user", "bad_tool"]
    );
  });

  it("reports invalid tool entries without invoking the rules", () => {
    const result = runCli(["--json", "-"], JSON.stringify([validTool, null]));

    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(
      result.stderr.includes('Invalid tool definition at index 1 in "stdin"')
    );
    assert.ok(!result.stderr.includes("TypeError"));
  });

  it("reports malformed schema properties and required lists as invalid input", () => {
    for (const input of [{ properties: [] }, { required: [42] }]) {
      const malformed = {
        ...validTool,
        inputSchema: { ...validTool.inputSchema, ...input },
        name: "get_profile",
      };
      const result = runCli(
        ["--json", "-"],
        JSON.stringify([validTool, malformed])
      );

      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.ok(
        result.stderr.includes('Invalid tool definition at index 1 in "stdin"')
      );
    }
  });

  it("still lints tools whose descriptions were omitted", () => {
    const result = runCli(
      ["--json", "-"],
      JSON.stringify({ ...validTool, description: undefined })
    );

    assert.equal(result.status, 1);
    assert.ok(result.stdout.includes("description-length"));
    assert.equal(result.stderr, "");
  });

  it("reports a missing parameter description when its value is not a string", () => {
    const tool = {
      ...validTool,
      inputSchema: {
        ...validTool.inputSchema,
        properties: { userId: { description: 42, type: "string" } },
      },
    };

    const result = runCli(["--json", "-"], JSON.stringify(tool));

    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes("require-param-descriptions"));
    assert.ok(result.stdout.includes("Parameter 'userId' has no description"));
    assert.equal(result.stderr, "");
  });

  it("rejects a JSON report request without an input path", () => {
    const result = runCli(["--json"]);

    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("Expected an input path or - for stdin"));
  });

  it("rejects a second input path instead of silently ignoring it", () => {
    const result = runCli(
      ["-", "second.json", "--json"],
      JSON.stringify(validTool)
    );

    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("Expected a single input path"));
  });

  it("reads a flag-like filename after the options delimiter", (context) => {
    const cwd = mkdtempSync(join(tmpdir(), "mcp-tool-lint-"));
    context.after(() => rmSync(cwd, { force: true, recursive: true }));
    const fixture = join(cwd, "--help");
    writeFileSync(fixture, JSON.stringify(validTool));

    const result = spawnSync(
      process.execPath,
      [cliPath, "--json", "--", "--help"],
      {
        cwd,
        encoding: "utf-8",
      }
    );

    assert.equal(result.status, 0);
    const output = JSON.parse(result.stdout) as {
      source: string;
      summary: { passed: boolean };
    };
    assert.equal(output.source, fixture);
    assert.equal(output.summary.passed, true);
  });

  it("rejects an unknown option before the options delimiter", (context) => {
    const cwd = mkdtempSync(join(tmpdir(), "mcp-tool-lint-"));
    context.after(() => rmSync(cwd, { force: true, recursive: true }));
    const unknownOption = "--jsno";
    writeFileSync(join(cwd, unknownOption), JSON.stringify(validTool));

    const result = spawnSync(process.execPath, [cliPath, unknownOption], {
      cwd,
      encoding: "utf-8",
    });

    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`Unknown option: ${unknownOption}`));
  });

  it("reads JSON output from a file path", () => {
    const fixture = join(
      mkdtempSync(join(tmpdir(), "mcp-tool-lint-")),
      "tools.json"
    );
    writeFileSync(fixture, JSON.stringify(validTool));

    const result = runCli(["--json", fixture]);

    assert.equal(result.status, 0);
    const output = JSON.parse(result.stdout) as {
      source: string;
      summary: { passed: boolean };
    };
    assert.equal(output.source, fixture);
    assert.equal(output.summary.passed, true);
  });
});
