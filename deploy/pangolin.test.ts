import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stub } from "./test-helpers.ts";

vi.setConfig({ testTimeout: 30_000 });

const here = dirname(fileURLToPath(import.meta.url));
const PANGOLIN = join(here, "pangolin");

const ORIGINAL_IMAGE = "ghcr.io/sbwilson/pangolin:latest";
const STUB_DIGEST = "sha256:1234567890123456789012345678901234567890123456789012345678901234";
const ORIGINAL_ENV = `PANGOLIN_IMAGE=${ORIGINAL_IMAGE}\nPANGOLIN_DATA_DIR=/data\n`;
const ORIGINAL_COMPOSE = `services:\n  pangolin:\n    image: ${ORIGINAL_IMAGE}\n`;

let root: string;
let homeDir: string;
// The data volume's host path, and the upgrade copies' directory in it.
let dataDir: string;
let copiesDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pangolin-test-"));
  homeDir = join(root, "opt", "pangolin");
  mkdirSync(homeDir, { recursive: true });
  dataDir = join(root, "data");
  mkdirSync(dataDir);
  copiesDir = join(dataDir, "upgrade-copies");
  writeFileSync(join(homeDir, "compose.yaml"), ORIGINAL_COMPOSE);
  writeFileSync(join(homeDir, ".env"), ORIGINAL_ENV);
  writeFileSync(join(homeDir, "cosign.pub"), "public key");
  // ensure /usr/local/bin exists for backup
  mkdirSync(join(root, "usr", "local", "bin"), { recursive: true });
  writeFileSync(join(root, "usr", "local", "bin", "pangolin"), "# bin");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function at(path: string): string {
  return join(root, path);
}

/** The upgrade copies of `kind` (pre-upgrade or rolled-back) in the data volume. */
function copies(kind: "pre-upgrade" | "rolled-back"): string[] {
  if (!existsSync(copiesDir)) return [];
  return readdirSync(copiesDir)
    .filter((f) => f.startsWith(`${kind}-`))
    .sort();
}

function dockerStubLines(): string[] {
  return [
    `echo "docker $*" >> "${at("cmd.log")}"`,
    'case "$*" in',
    '  "compose "*ps*pangolin*)',
    '    [ "$STUB_RUNNING" = 1 ] && echo "container-id" || exit 0',
    "    ;;",
    // Health status — pre-upgrade uses STUB_HEALTH; post-upgrade (after .env.bak exists) uses STUB_HEALTH_AFTER
    '  "inspect --format {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} container-id")',
    `    if [ -f "\${HOME_DIR}/.env.bak" ]; then`,
    `      echo "\${STUB_HEALTH_AFTER:-healthy}"`,
    "    else",
    `      echo "\${STUB_HEALTH:-healthy}"`,
    "    fi",
    "    ;;",
    // New-container health check (after up -d)
    '  "inspect --format {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} "*)',
    `    echo "\${STUB_HEALTH_AFTER:-healthy}"`,
    "    ;;",
    // Current image from running container
    '  "inspect --format {{.Config.Image}} container-id")',
    `    echo "\${STUB_IMAGE:-${ORIGINAL_IMAGE}}"`,
    "    ;;",
    // The digest the pulled tag resolves to
    '  "inspect --format"*RepoDigests*)',
    `    echo "ghcr.io/sbwilson/pangolin@${STUB_DIGEST}"`,
    "    ;;",
    // Volume name from Mounts (capture DATA_VOL)
    '  "inspect --format"*"Mounts"*)',
    `    echo "${dataDir}"`,
    "    ;;",
    // cosign verify — output JSON with docker-manifest-digest
    "  *cosign*verify*)",
    `    [ "$STUB_BAD_SIG" = 1 ] && { echo "bad signature" >&2; exit 1; }`,
    `    printf '[{"critical":{"image":{"docker-manifest-digest":"${STUB_DIGEST}"}}}]\\n'`,
    "    ;;",
    // compose stop
    '  "compose "*stop*pangolin*)',
    `    [ -f "\${HOME_DIR}/.env.bak" ] && [ "$STUB_ROLLBACK_FAIL" = 1 ] && { echo "stop failed" >&2; exit 1; }`,
    "    ;;",
    // compose up
    '  "compose "*up*pangolin*)',
    "    ;;",
    // DB backup/restore (one-off sh -c in the running image)
    "  *entrypoint*sh*-c*sqlite*|*entrypoint*sh*-c*cp*backup*|*entrypoint*sh*-c*rm*sqlite*|*entrypoint*sh*-c*upgrade-failed*)",
    `    [ "$STUB_BACKUP_FAIL" = 1 ] && [ ! -f "\${HOME_DIR}/.env.bak" ] && exit 1`,
    '    [ "$STUB_BACKUP_FAIL" = 1 ] && case "$*" in *"cp -a /data"*) exit 1 ;; esac',
    '    case "$*" in *sha256sum*) [ "$STUB_COPY_MISMATCH" = 1 ] && exit 1 ;; esac',
    // The rollback restore: the guard may be made to fail; otherwise it records that it ran.
    '    case "$*" in *"[ -s /backup"*)',
    '      [ "$STUB_RESTORE_GUARD_FAIL" = 1 ] && exit 1',
    `      echo restore-ran >> "${at("cmd.log")}" ;; esac`,
    // A real copy lands in the host directory mounted at /backup (empty when STUB_BACKUP_EMPTY=1).
    '    case "$*" in *"cp -a /data"*)',
    `      a="$*"; d=\${a#*-v }; d=\${d#*-v }; d=\${d%%:/backup*}`,
    '      if [ "$STUB_BACKUP_EMPTY" = 1 ]; then : > "$d/pangolin.sqlite"; else echo db > "$d/pangolin.sqlite"; fi ;; esac',
    "    ;;",
    // Extract files from new image into staging
    `  *"${ORIGINAL_IMAGE.replace(/\//g, "\\/")}*sh*-c*cp*/app/deploy"*|*"ghcr.io"*"sh -c 'cp /app/deploy"*)`,
    `    mkdir -p "\${HOME_DIR}/staging"`,
    `    printf '%s' "${ORIGINAL_COMPOSE}" > "\${HOME_DIR}/staging/compose.yaml"`,
    `    echo "# bin" > "\${HOME_DIR}/staging/pangolin"`,
    "    ;;",
    // staging for any target image
    "  *sh*-c*cp*/app/deploy*)",
    `    mkdir -p "\${HOME_DIR}/staging"`,
    `    printf '%s' "${ORIGINAL_COMPOSE}" > "\${HOME_DIR}/staging/compose.yaml"`,
    `    echo "# bin" > "\${HOME_DIR}/staging/pangolin"`,
    "    ;;",
    // pull
    "  *pull*)",
    "    ;;",
    "  *)",
    "    ;;",
    "esac",
    "exit 0",
  ];
}

function stubEnv(env: Record<string, string> = {}): Record<string, string> {
  const bin = at("bin");
  mkdirSync(bin, { recursive: true });
  stub(bin, "docker", dockerStubLines());

  return {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    PANGOLIN_HOME: homeDir,
    HOME_DIR: homeDir,
    ...env,
  };
}

function runUpgrade(tag: string, env: Record<string, string> = {}) {
  // Redirect /usr/local/bin references to the test root so backup/restore work
  const scriptContent = readFileSync(PANGOLIN, "utf8");
  const tmpScript = at("pangolin.sh");
  writeFileSync(
    tmpScript,
    scriptContent.replace(/\/usr\/local\/bin/g, join(root, "usr", "local", "bin")),
  );
  chmodSync(tmpScript, 0o755);

  const result = spawnSync(tmpScript, ["upgrade", tag], {
    encoding: "utf8",
    env: stubEnv(env),
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    logs: existsSync(at("cmd.log")) ? readFileSync(at("cmd.log"), "utf8") : "",
  };
}

describe("pangolin upgrade", () => {
  it("succeeds when healthy and signature is valid", () => {
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("Upgrade to v2.0 successful");

    const envContent = readFileSync(join(homeDir, ".env"), "utf8");
    expect(envContent).toContain(`PANGOLIN_IMAGE=ghcr.io/sbwilson/pangolin@${STUB_DIGEST}`);
  });

  it("upgrades a locally built image (pangolin:local) from the release repository", () => {
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_IMAGE: "pangolin:local" });
    expect(res.status, res.stderr).toBe(0);
    expect(res.logs).toContain("pull -q ghcr.io/sbwilson/pangolin:v2.0");
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toContain(
      `PANGOLIN_IMAGE=ghcr.io/sbwilson/pangolin@${STUB_DIGEST}`,
    );
  });

  it("restarts the previous stack when the upgrade dies after stopping it", () => {
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_BACKUP_FAIL: "1" });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("restarting the previous stack");
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
    // stop, then up again
    expect(res.logs.lastIndexOf("compose")).toBeGreaterThan(res.logs.indexOf("stop"));
    expect(res.logs).toMatch(/stop[\s\S]*up -d/);
  });

  it.each([
    ["fails", { STUB_BACKUP_FAIL: "1" }],
    ["is empty", { STUB_BACKUP_EMPTY: "1" }],
  ])("aborts before replacing anything when the database copy %s", (_name, extra) => {
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1", ...extra });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("upgrade aborted, nothing was changed");
    expect(res.logs).not.toContain("rm -f /data");
    expect(res.logs).toMatch(/stop[\s\S]*up -d/);
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
    expect(existsSync(join(homeDir, ".env.bak"))).toBe(false);
    expect(copies("pre-upgrade")).toEqual([]);
  });

  it("creates the pre-upgrade copy 0700, in upgrade-copies/ (0700) in the data volume", () => {
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(res.status, res.stderr).toBe(0);
    const dirs = copies("pre-upgrade");
    expect(dirs).toHaveLength(1);
    expect(statSync(copiesDir).mode & 0o777).toBe(0o700);
    expect(statSync(join(copiesDir, dirs[0] ?? "")).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(copiesDir, dirs[0] ?? "", "pangolin.sqlite"), "utf8")).toBe("db\n");
    // Nothing on the system disk beside the install.
    expect(readdirSync(homeDir).filter((f) => /^(pre-upgrade|rolled-back)-/.test(f))).toEqual([]);
  });

  it("makes an existing upgrade-copies/ private again", () => {
    mkdirSync(copiesDir, { mode: 0o755 });
    chmodSync(copiesDir, 0o755);
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(res.status, res.stderr).toBe(0);
    expect(statSync(copiesDir).mode & 0o777).toBe(0o700);
  });

  it("refuses an upgrade-copies that is a symlink, and restarts the previous stack", () => {
    mkdirSync(at("elsewhere"));
    chmodSync(at("elsewhere"), 0o755);
    symlinkSync(at("elsewhere"), copiesDir);
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("is not a directory");
    // Never followed: the target keeps its mode and gets no copy.
    expect(statSync(at("elsewhere")).mode & 0o777).toBe(0o755);
    expect(readdirSync(at("elsewhere"))).toEqual([]);
    expect(res.logs).toMatch(/stop[\s\S]*up -d/);
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
  });

  it("refuses an upgrade-copies that is a regular file", () => {
    writeFileSync(copiesDir, "not a directory");
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("is not a directory");
    expect(readFileSync(copiesDir, "utf8")).toBe("not a directory");
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
  });

  it("moves no old copy and prunes nothing when the upgrade aborts at the copy", () => {
    mkdirSync(copiesDir, { mode: 0o700 });
    for (const name of [
      "rolled-back-20200101000000",
      "rolled-back-20200102000000",
      "rolled-back-20200103000000",
    ]) {
      mkdirSync(join(copiesDir, name));
    }
    mkdirSync(join(homeDir, "pre-upgrade-20200101000000"));
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_BACKUP_FAIL: "1" });
    expect(res.status).toBe(1);
    expect(copies("rolled-back")).toHaveLength(3);
    expect(existsSync(join(homeDir, "pre-upgrade-20200101000000"))).toBe(true);
  });

  it("leaves both copies alone when the same name is already in upgrade-copies", () => {
    const name = "rolled-back-20200101000000";
    mkdirSync(join(copiesDir, name), { recursive: true });
    writeFileSync(join(copiesDir, name, "pangolin.sqlite"), "already there");
    mkdirSync(join(homeDir, name));
    writeFileSync(join(homeDir, name, "pangolin.sqlite"), "beside the install");
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).toMatch(/warning: could not move .*rolled-back-20200101000000/);
    expect(readFileSync(join(homeDir, name, "pangolin.sqlite"), "utf8")).toBe("beside the install");
    expect(readdirSync(join(copiesDir, name))).toEqual(["pangolin.sqlite"]);
    expect(readFileSync(join(copiesDir, name, "pangolin.sqlite"), "utf8")).toBe("already there");
  });

  it("moves the copies an earlier release kept beside the install, then keeps two of each", () => {
    for (const [name, age] of [
      ["pre-upgrade-20200101000000", 300],
      ["pre-upgrade-20200102000000", 200],
      ["rolled-back-20200101000000", 150],
      ["rolled-back-20200102000000", 120],
      ["rolled-back-20200103000000", 100],
    ] as const) {
      mkdirSync(join(homeDir, name), { mode: 0o700 });
      writeFileSync(join(homeDir, name, "pangolin.sqlite"), name);
      const when = new Date(Date.now() - age * 1000);
      utimesSync(join(homeDir, name), when, when);
    }
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(res.status, res.stderr).toBe(0);
    expect(readdirSync(homeDir).filter((f) => /^(pre-upgrade|rolled-back)-/.test(f))).toEqual([]);
    // The new copy and the newest old one; the oldest pruned.
    const pre = copies("pre-upgrade");
    expect(pre).toHaveLength(2);
    expect(pre).toContain("pre-upgrade-20200102000000");
    expect(pre).not.toContain("pre-upgrade-20200101000000");
    expect(copies("rolled-back")).toEqual([
      "rolled-back-20200102000000",
      "rolled-back-20200103000000",
    ]);
    expect(
      readFileSync(join(copiesDir, "rolled-back-20200103000000", "pangolin.sqlite"), "utf8"),
    ).toBe("rolled-back-20200103000000");
  });

  it("warns and leaves an old copy where it is when it cannot be moved, with no partial copy", () => {
    mkdirSync(join(homeDir, "rolled-back-20200101000000"), { mode: 0o700 });
    writeFileSync(join(homeDir, "rolled-back-20200101000000", "pangolin.sqlite"), "precious");
    mkdirSync(at("bin"), { recursive: true });
    // A cross-disk move that dies partway: part of the copy is written, the original stays.
    stub(at("bin"), "mv", [
      'case "$*" in *rolled-back-20200101000000*)',
      '  for last; do :; done; mkdir -p "$last"; echo partial > "$last/pangolin.sqlite"; exit 1 ;;',
      "esac",
      'exec /bin/mv "$@"',
    ]);
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).toMatch(/warning: could not move .*rolled-back-20200101000000/);
    expect(
      readFileSync(join(homeDir, "rolled-back-20200101000000", "pangolin.sqlite"), "utf8"),
    ).toBe("precious");
    expect(readdirSync(copiesDir).filter((f) => f.startsWith(".moving-"))).toEqual([]);
    expect(copies("rolled-back")).toEqual([]);
  });

  it("keeps .env 0600 through a successful upgrade, and leaves no .env.new", () => {
    chmodSync(join(homeDir, ".env"), 0o600);
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(res.status, res.stderr).toBe(0);
    expect(statSync(join(homeDir, ".env")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(homeDir, ".env.new"))).toBe(false);
  });

  it("keeps .env.bak private while the upgrade runs", () => {
    chmodSync(join(homeDir, ".env"), 0o644);
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_HEALTH_AFTER: "unhealthy" });
    expect(res.status).toBe(1);
    // rolled back: the restored .env came from the private .env.bak
    expect(statSync(join(homeDir, ".env")).mode & 0o777).toBe(0o600);
  });

  it("restores the database in a rollback when the copy is good", () => {
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_HEALTH_AFTER: "unhealthy" });
    expect(res.status).toBe(1);
    expect(res.logs).toContain("restore-ran");
  });

  it("restarts the previous stack, and leaves the live database alone, when the rollback restore is refused", () => {
    const res = runUpgrade("v2.0", {
      STUB_RUNNING: "1",
      STUB_HEALTH_AFTER: "unhealthy",
      STUB_RESTORE_GUARD_FAIL: "1",
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("could not restore the DB copy");
    expect(res.stderr).toContain("pre-upgrade-");
    expect(res.logs).not.toContain("restore-ran");
    expect(res.logs).toMatch(/up -d[\s\S]*up -d/);
    expect(res.logs.trimEnd().split("\n").pop()).toMatch(/up -d/);
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
    expect(readFileSync(join(homeDir, "compose.yaml"), "utf8")).toBe(ORIGINAL_COMPOSE);
    for (const f of [".env.bak", "compose.yaml.bak", "pangolin.bak"]) {
      expect(existsSync(join(homeDir, f))).toBe(false);
    }
  });

  it("removes the .bak files after a successful upgrade", () => {
    const ok = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(ok.status, ok.stderr).toBe(0);
    for (const f of [".env.bak", "compose.yaml.bak", "pangolin.bak"]) {
      expect(existsSync(join(homeDir, f))).toBe(false);
    }
  });

  it("aborts when the copy does not hash the same as the original", () => {
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_COPY_MISMATCH: "1" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("does not match the original");
    expect(copies("pre-upgrade")).toEqual([]);
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
  });

  it("never reuses or removes an existing backup directory", () => {
    mkdirSync(join(copiesDir, "pre-upgrade-20260101000000"), { recursive: true });
    writeFileSync(join(copiesDir, "pre-upgrade-20260101000000", "pangolin.sqlite"), "precious");
    mkdirSync(at("bin"), { recursive: true });
    stub(at("bin"), "date", ["echo 20260101000000"]);
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("could not create");
    expect(
      readFileSync(join(copiesDir, "pre-upgrade-20260101000000", "pangolin.sqlite"), "utf8"),
    ).toBe("precious");
  });

  it("sets a leftover .bak aside as .bak.stale instead of deleting it, and drops it after a good upgrade", () => {
    writeFileSync(join(homeDir, ".env.bak"), "stale");
    const bad = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_BACKUP_FAIL: "1" });
    expect(bad.status).not.toBe(0);
    expect(readFileSync(join(homeDir, ".env.bak.stale"), "utf8")).toBe("stale");
    const ok = runUpgrade("v2.0", { STUB_RUNNING: "1" });
    expect(ok.status, ok.stderr).toBe(0);
    expect(existsSync(join(homeDir, ".env.bak.stale"))).toBe(false);
  });

  it("never restores a .bak left by an earlier upgrade when this one is interrupted", () => {
    for (const f of [".env.bak", "compose.yaml.bak", "pangolin.bak"]) {
      writeFileSync(join(homeDir, f), "stale");
    }
    const bad = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_BACKUP_FAIL: "1" });
    expect(bad.status).not.toBe(0);
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
    expect(readFileSync(join(homeDir, "compose.yaml"), "utf8")).toBe(ORIGINAL_COMPOSE);
    expect(readFileSync(join(root, "usr", "local", "bin", "pangolin"), "utf8")).toBe("# bin");
  });

  it("waits 60 seconds for health by default, and PANGOLIN_UPGRADE_TIMEOUT changes that", () => {
    const script = readFileSync(PANGOLIN, "utf8");
    // The wait loop reads the setting; nothing else hardcodes the 60.
    expect(script).toContain('while [ $WAITED -lt "$UPGRADE_TIMEOUT" ]');
    expect(script).toMatch(/\$\{PANGOLIN_UPGRADE_TIMEOUT:-60\}/);
    // A stack that never reports healthy: rolls back after the configured wait (3s steps).
    const slow = runUpgrade("v2.0", {
      STUB_RUNNING: "1",
      STUB_HEALTH_AFTER: "starting",
      PANGOLIN_UPGRADE_TIMEOUT: "3",
    });
    expect(slow.status).toBe(1);
    expect(slow.stderr).toContain("rolled back");
    expect(slow.logs.match(/^.*inspect.*$/gm)?.length).toBeGreaterThan(0);
  });

  it.each(["abc", "0", "-5", "1.5", "", "010", "5s"])(
    "refuses PANGOLIN_UPGRADE_TIMEOUT=%j before stopping anything",
    (value) => {
      const res = runUpgrade("v2.0", { STUB_RUNNING: "1", PANGOLIN_UPGRADE_TIMEOUT: value });
      // An empty value falls back to the default: it is not an error.
      if (value === "") {
        expect(res.status).toBe(0);
        return;
      }
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("PANGOLIN_UPGRADE_TIMEOUT must be a positive whole number");
      expect(res.logs).not.toMatch(/stop/);
      expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
    },
  );

  it("refuses if bad signature", () => {
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_BAD_SIG: "1" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("bad signature");
    // Nothing should have changed
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
  });

  it("refuses if stack is unhealthy before upgrade", () => {
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_HEALTH: "starting" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("refusing to upgrade");
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
  });

  it("rolls back if new image is unhealthy after upgrade", () => {
    const res = runUpgrade("v2.0", { STUB_RUNNING: "1", STUB_HEALTH_AFTER: "unhealthy" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("upgrade failed during health check. rolled back");
    // .env and compose.yaml must be restored to their original content
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
    expect(readFileSync(join(homeDir, "compose.yaml"), "utf8")).toBe(ORIGINAL_COMPOSE);
  });

  it("exits 1 and reports location when rollback compose stop fails", () => {
    // STUB_ROLLBACK_FAIL makes compose stop fail during rollback;
    // the script should warn but still restore files and proceed.
    const res = runUpgrade("v2.0", {
      STUB_RUNNING: "1",
      STUB_HEALTH_AFTER: "unhealthy",
      STUB_ROLLBACK_FAIL: "1",
    });
    expect(res.status).toBe(1);
    // Script warns about stop failure but still rolled back
    expect(res.stderr).toContain("warning: stop failed during rollback");
    expect(res.stderr).toContain("upgrade failed during health check. rolled back");
  });

  it("prints already on this version if same digest", () => {
    const res = runUpgrade("v2.0", {
      STUB_RUNNING: "1",
      STUB_IMAGE: `ghcr.io/sbwilson/pangolin@${STUB_DIGEST}`,
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("already on v2.0");
    // .env must be untouched
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toBe(ORIGINAL_ENV);
  });

  it("refuses if stack is not running", () => {
    // STUB_RUNNING not set → compose ps returns empty → not running
    const res = runUpgrade("v2.0", {});
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("refusing to upgrade: stack is not running");
  });
});

// Seam S11d (spike "Check the suspected seams"), fixed by story 11.8. The rollback used to replace
// the live database with the pre-upgrade copy (`rm -f /data/pangolin.sqlite*`, then the copy), so
// anything the new server wrote while the upgrade waited for it to turn healthy was lost. It now
// keeps that database in a 0700 rolled-back-<stamp>/ first. This stub runs the script's own
// `sh -c` steps against real directories (/data and /backup mapped to host paths), and the new
// server "writes" when it starts.
describe("pangolin upgrade rollback and the new server's writes (seam S11d)", () => {
  function realStub(dataDir: string): Record<string, string> {
    const bin = at("bin");
    mkdirSync(bin, { recursive: true });
    stub(bin, "docker", [
      `echo "docker $*" >> "${at("cmd.log")}"`,
      // `compose --project-directory DIR -f FILE <subcommand> ...`: match the subcommand by
      // its position, never by a substring a temporary path could contain.
      'if [ "$1" = compose ]; then',
      '  case "$6" in',
      "    ps) echo container-id ;;",
      // The new server starts and writes before its health check fails.
      "    up)",
      `      [ -f "${homeDir}/.env.bak" ] && echo "written by the new server" >> "${dataDir}/pangolin.sqlite" && echo new-server-wrote >> "${at("cmd.log")}" ;;`,
      "  esac",
      "  exit 0",
      "fi",
      'case "$*" in',
      '  "inspect --format {{if .State.Health}}"*)',
      `    if [ -f "${homeDir}/.env.bak" ]; then echo unhealthy; else echo healthy; fi ;;`,
      `  "inspect --format {{.Config.Image}} container-id") echo "${ORIGINAL_IMAGE}" ;;`,
      `  "inspect --format"*RepoDigests*) echo "ghcr.io/sbwilson/pangolin@${STUB_DIGEST}" ;;`,
      `  "inspect --format"*Mounts*) echo "${dataDir}" ;;`,
      "  *cosign*verify*) ;;",
      '  *"cp /app/deploy"*)',
      `    printf '%s' "${ORIGINAL_COMPOSE}" > "${homeDir}/staging/compose.yaml"`,
      `    echo "# bin" > "${homeDir}/staging/pangolin" ;;`,
      // A one-off `run ... -v X:/data -v Y:/backup ... -c CMD`: run CMD here, on X and Y.
      "  run*)",
      "    data=; backup=; cmd=; prev=",
      '    for a in "$@"; do',
      '      if [ "$prev" = -v ]; then',
      '        case "$a" in *:/data*) data=$(echo "$a" | sed "s|:/data.*||") ;; *:/backup*) backup=$(echo "$a" | sed "s|:/backup.*||") ;; esac',
      "      fi",
      '      [ "$prev" = -c ] && cmd=$a',
      "      prev=$a",
      "    done",
      // STUB_KEEP_FAIL makes the rollback's keep-aside copy fail.
      '    case "$cmd" in "for f in /data/pangolin.sqlite"*) [ -z "$STUB_KEEP_FAIL" ] || exit 1 ;; esac',
      '    cmd=$(printf "%s" "$cmd" | sed -e "s|/data|$data|g" -e "s|/backup|$backup|g")',
      '    exec sh -c "$cmd" ;;',
      "esac",
      "exit 0",
    ]);
    return { ...process.env, PATH: `${bin}:${process.env.PATH}`, PANGOLIN_HOME: homeDir };
  }

  function rollBack(dataDir: string, extra: Record<string, string> = {}) {
    const script = at("pangolin.sh");
    writeFileSync(
      script,
      readFileSync(PANGOLIN, "utf8").replace(
        /\/usr\/local\/bin/g,
        join(root, "usr", "local", "bin"),
      ),
    );
    chmodSync(script, 0o755);
    return spawnSync(script, ["upgrade", "v2.0"], {
      encoding: "utf8",
      env: { ...realStub(dataDir), PANGOLIN_UPGRADE_TIMEOUT: "3", ...extra },
    });
  }

  const rolledBack = () => copies("rolled-back");

  it("S11d: a rollback keeps what the new server wrote during the health wait", () => {
    writeFileSync(join(dataDir, "pangolin.sqlite"), "before the upgrade\n");
    const res = rollBack(dataDir);
    expect(res.stderr).toContain("pangolin: upgrade failed during health check. rolled back");
    expect(readFileSync(at("cmd.log"), "utf8")).toContain("new-server-wrote");
    expect(readFileSync(join(dataDir, "pangolin.sqlite"), "utf8")).toBe("before the upgrade\n");
    // Not lost: kept in the data directory or beside the install for the operator to recover.
    const kept = spawnSync("grep", ["-rl", "written by the new server", dataDir, homeDir], {
      encoding: "utf8",
    });
    expect(kept.stdout.trim()).not.toBe("");
    // In a 0700 rolled-back-<stamp>/ beside the pre-upgrade copy, in the data volume's
    // upgrade-copies/, named in the message.
    const [dir] = rolledBack();
    expect(dir).toBeDefined();
    expect(copies("pre-upgrade")).toHaveLength(1);
    expect(statSync(join(copiesDir, dir ?? "")).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(copiesDir, dir ?? "", "pangolin.sqlite"), "utf8")).toBe(
      "before the upgrade\nwritten by the new server\n",
    );
    expect(res.stderr).toContain(`is kept in ${join(copiesDir, dir ?? "")}`);
    // The live database files are not among them, and nothing is kept on the system disk.
    expect(readdirSync(homeDir).filter((f) => /^(pre-upgrade|rolled-back)-/.test(f))).toEqual([]);
  });

  it("keeps only the last two rolled-back copies", () => {
    writeFileSync(join(dataDir, "pangolin.sqlite"), "before the upgrade\n");
    for (const [name, age] of [
      ["rolled-back-20200101000000", 200],
      ["rolled-back-20200102000000", 100],
    ] as const) {
      mkdirSync(join(copiesDir, name), { mode: 0o700, recursive: true });
      const when = new Date(Date.now() - age * 1000);
      utimesSync(join(copiesDir, name), when, when);
    }
    rollBack(dataDir);
    const left = rolledBack().sort();
    expect(left).toHaveLength(2);
    expect(left).toContain("rolled-back-20200102000000");
    expect(left).not.toContain("rolled-back-20200101000000");
  });

  it("leaves the live database alone when the upgraded one cannot be kept", () => {
    writeFileSync(join(dataDir, "pangolin.sqlite"), "before the upgrade\n");
    const res = rollBack(dataDir, { STUB_KEEP_FAIL: "1" });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/the live database was not touched/);
    expect(res.stderr).toMatch(/the pre-upgrade copy is in .*upgrade-copies\/pre-upgrade-\d+/);
    expect(readFileSync(join(dataDir, "pangolin.sqlite"), "utf8")).toContain(
      "written by the new server",
    );
    // No empty rolled-back directory is left to crowd out a real kept copy when pruning.
    expect(rolledBack()).toEqual([]);
    // The exit trap brings the previous stack back: its .env, and compose up after the failure.
    expect(readFileSync(join(homeDir, ".env"), "utf8")).toContain(ORIGINAL_IMAGE);
    expect(existsSync(join(homeDir, ".env.bak"))).toBe(false);
    const log = readFileSync(at("cmd.log"), "utf8").trim().split("\n");
    expect(log.at(-1)).toMatch(/compose .* up -d pangolin$/);
  });
});

// `pangolin reconfigure`: extract the deploy files from the image .env pins into its own staging
// directory, then run install.sh from there with --reconfigure and the operator's flags. The
// extraction has to leave real files where the mount was, so this suite stubs docker itself.
describe("pangolin reconfigure", () => {
  function reconfigureEnv(extra: Record<string, string> = {}): Record<string, string> {
    const bin = at("bin");
    mkdirSync(bin, { recursive: true });
    stub(bin, "docker", [
      `echo "docker $*" >> "${at("cmd.log")}"`,
      'case "$*" in',
      // `run --rm --user 0 -v SRC:/staging IMAGE sh -c 'cp -r /app/deploy/. /staging/'`: play
      // the image copy-out by leaving an install.sh in SRC that echoes what it is called with.
      // With STUB_EXTRACT_FAIL the pull (or copy) fails, as on an unpullable image.
      '  *"cp -r /app/deploy/. /staging/"*)',
      '    if [ -n "$STUB_EXTRACT_FAIL" ]; then echo "Unable to find image" >&2; exit 1; fi',
      "    src=",
      '    for a in "$@"; do case "$a" in *:/staging) src=$(echo "$a" | cut -d: -f1) ;; esac; done',
      // STUB_OLD_INSTALL plays an extracted installer that predates --reconfigure (no marker).
      '    if [ -n "$STUB_OLD_INSTALL" ]; then',
      `      printf '#!/bin/sh\\necho "predating install.sh: $*"\\n' > "$src/install.sh"`,
      "    else",
      `      printf '#!/bin/sh\\n# flags: --reconfigure\\necho "staged install.sh: $*"\\n' > "$src/install.sh"`,
      "    fi",
      '    chmod +x "$src/install.sh"',
      "    exit 0 ;;",
      "esac",
      "exit 0",
    ]);
    return {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      PANGOLIN_HOME: homeDir,
      ...extra,
    };
  }

  function reconfigure(...args: string[]) {
    return spawnSync(PANGOLIN, ["reconfigure", ...args], {
      encoding: "utf8",
      env: reconfigureEnv(),
    });
  }

  const cmdLog = (): string =>
    existsSync(at("cmd.log")) ? readFileSync(at("cmd.log"), "utf8") : "";

  it("says the same usage line as --help for it", () => {
    expect(readFileSync(PANGOLIN, "utf8")).toContain(
      "sudo pangolin reconfigure [--proxy-host IP[,...]] [--admin-network CIDR] [--dns IP[,...]] [--force]",
    );
  });

  it("extracts install.sh from the pinned image and re-runs it with --reconfigure and the flags", () => {
    const res = reconfigure("--proxy-host", "proxy.example.com", "--force");
    expect(res.status, res.stderr).toBe(0);
    expect(cmdLog()).toContain(
      `docker run --rm --user 0 -v ${homeDir}/reconfigure-staging:/staging ${ORIGINAL_IMAGE} sh -c cp -r /app/deploy/. /staging/`,
    );
    // The staged installer gets --reconfigure plus the operator's flags, in order.
    expect(res.stdout).toContain(
      "staged install.sh: --reconfigure --proxy-host proxy.example.com --force",
    );
  });

  it("takes the image from .env, not a hardcoded tag", () => {
    writeFileSync(join(homeDir, ".env"), "PANGOLIN_IMAGE=registry.example.com/pangolin:my-tag\n");
    const res = reconfigure();
    expect(res.status, res.stderr).toBe(0);
    expect(cmdLog()).toContain("-v ");
    expect(cmdLog()).toContain(
      "registry.example.com/pangolin:my-tag sh -c cp -r /app/deploy/. /staging/",
    );
  });

  it("says what to do when .env carries no image", () => {
    writeFileSync(join(homeDir, ".env"), "PANGOLIN_ADMIN_NETWORK=10.55.0.0/16\n");
    const res = reconfigure();
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("no PANGOLIN_IMAGE");
    expect(cmdLog()).toBe("");
  });

  it("stages in its own directory, never the one upgrade uses", () => {
    // A staging dir left by an upgrade stays untouched, and is never mounted for this.
    mkdirSync(join(homeDir, "staging"), { recursive: true });
    writeFileSync(join(homeDir, "staging", "marker"), "upgrade");
    const res = reconfigure();
    expect(res.status, res.stderr).toBe(0);
    expect(readFileSync(join(homeDir, "staging", "marker"), "utf8")).toBe("upgrade");
    expect(cmdLog()).not.toContain(`-v ${homeDir}/staging:`);
    expect(existsSync(join(homeDir, "reconfigure-staging", "install.sh"))).toBe(true);
  });

  it("stops before extracting when the url is not an install", () => {
    const res = spawnSync(PANGOLIN, ["reconfigure"], {
      encoding: "utf8",
      env: { ...reconfigureEnv(), PANGOLIN_HOME: join(root, "nowhere") },
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("is Pangolin Money installed");
    expect(cmdLog()).toBe("");
  });

  it("points at pangolin upgrade when the image cannot be extracted", () => {
    const res = spawnSync(PANGOLIN, ["reconfigure"], {
      encoding: "utf8",
      env: reconfigureEnv({ STUB_EXTRACT_FAIL: "1" }),
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("could not extract the deploy files");
    expect(res.stderr).toContain("pangolin upgrade");
  });

  it("points at pangolin upgrade when the extracted installer predates --reconfigure", () => {
    const res = spawnSync(PANGOLIN, ["reconfigure"], {
      encoding: "utf8",
      env: reconfigureEnv({ STUB_OLD_INSTALL: "1" }),
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("predates --reconfigure");
    expect(res.stderr).toContain("pangolin upgrade");
    // The predating script was never run.
    expect(res.stdout).not.toContain("predating install.sh:");
  });
});

describe("pangolin reset-data (the host wrapper)", () => {
  /** A docker stub that records every command; `compose run` exits with STUB_RESET_CODE. */
  function resetEnv(extra: Record<string, string> = {}): Record<string, string> {
    const bin = at("bin");
    mkdirSync(bin, { recursive: true });
    stub(bin, "docker", [
      `echo "docker $*" >> "${at("cmd.log")}"`,
      'case "$*" in',
      '  *" run "*) [ -n "$STUB_RESET_CODE" ] && exit "$STUB_RESET_CODE"',
      "    ;;",
      "esac",
      "exit 0",
    ]);
    return {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      PANGOLIN_HOME: homeDir,
      HOME_DIR: homeDir,
      ...extra,
    };
  }

  function runReset(args: string[], extra: Record<string, string> = {}) {
    const res = spawnSync(PANGOLIN, ["reset-data", ...args], {
      encoding: "utf8",
      env: resetEnv(extra),
    });
    return {
      status: res.status,
      stdout: res.stdout,
      stderr: res.stderr,
      logs: existsSync(at("cmd.log")) ? readFileSync(at("cmd.log"), "utf8") : "",
    };
  }

  it("checks the arguments before stopping anything", () => {
    for (const args of [["--everything"], ["--yes", "--yes"], ["latest"]]) {
      const res = runReset(args);
      expect(res.status, args.join(" ")).toBe(2);
      expect(res.stderr).toContain("usage: pangolin reset-data");
      expect(res.logs).toBe(""); // the stack was never touched
    }
  });

  it("without --yes and without a terminal it refuses, before stopping the stack", () => {
    const res = runReset([]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("no terminal to ask on");
    expect(res.logs).toBe("");
  });

  it("--yes needs no terminal: runs the one-off with -T and starts the stack again whatever it exits", () => {
    const ok = runReset(["--yes"]);
    expect(ok.status).toBe(0);
    expect(ok.logs).toContain("run --rm --no-deps -T pangolin node dist/cli.js reset-data --yes");

    // A refused or failing run still leaves the stack running again afterwards.
    const failed = runReset(["--users", "--yes"], { STUB_RESET_CODE: "1" });
    expect(failed.status).toBe(1);
    expect(failed.logs).toContain(
      "run --rm --no-deps -T pangolin node dist/cli.js reset-data --users --yes",
    );
    const lines = failed.logs.trimEnd().split("\n");
    expect(lines.some((line) => line.includes("stop pangolin"))).toBe(true);
    expect(lines[lines.length - 1]).toContain("up -d pangolin"); // the restart is last
  });
});
