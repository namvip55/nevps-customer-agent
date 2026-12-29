import path from "node:path";
import type { ClaimedJob, JobLogLevel } from "./control-plane-client.js";
import type { SshTransport } from "./ssh-transport.js";

const RELEASE_ID_PATTERN = /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}$/;
const SAFE_PATH_PATTERN = /^\/opt\/[A-Za-z0-9._/-]+$/;
const SAFE_SERVICE_PATTERN = /^[A-Za-z0-9._@-]{2,64}$/;

export interface TemplateManifest {
  appRoot: string;
  serviceName: string;
  keepReleases: number;
  healthCheck: string;
}

export interface DeployExecutionResult {
  releaseId: string;
  previousReleaseId: string | null;
  sha256: string;
  serviceRestarted: boolean;
  healthCheckOk: boolean;
}

export interface RollbackExecutionResult {
  rolledBackTo: string;
  previousReleaseId: string | null;
  serviceRestarted: boolean;
  healthCheckOk: boolean;
}

export class DeployError extends Error {
  constructor(
    message: string,
    public readonly details: {
      releaseId?: string | null;
      previousReleaseId?: string | null;
      autoRolledBack?: boolean;
    } = {}
  ) {
    super(message);
    this.name = "DeployError";
  }
}

export type LogFn = (level: JobLogLevel, message: string) => void;

export function shellQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function isValidReleaseId(value: string | null | undefined): value is string {
  return typeof value === "string" && RELEASE_ID_PATTERN.test(value);
}

export function makeReleaseId(jobId: string, now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  const suffix = jobId.replace(/[^a-f0-9]/gi, "").toLowerCase().slice(0, 8).padEnd(8, "0");
  return `${stamp}-${suffix}`;
}

export function sanitizeRemoteFileName(name: string): string {
  const base = path.posix.basename(String(name ?? "").replace(/\\/g, "/"));
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 120);
  if (!cleaned) return "artifact.bin";
  return cleaned;
}

export function isZipFile(name: string): boolean {
  return /\.zip$/i.test(name.trim());
}

export function resolveTemplateManifest(job: ClaimedJob): TemplateManifest {
  const raw = job.template.manifest ?? {};
  const rawRoot = typeof raw.app_root === "string" ? raw.app_root.trim().replace(/\/+$/, "") : "/opt/nevps-app";
  const appRoot = SAFE_PATH_PATTERN.test(rawRoot) && !rawRoot.includes("..") ? rawRoot : "/opt/nevps-app";

  const rawService = typeof raw.service_name === "string" ? raw.service_name.trim() : "nevps-app";
  const serviceName = SAFE_SERVICE_PATTERN.test(rawService) ? rawService : "nevps-app";

  const keepNum = Number(raw.keep_releases);
  const keepReleases = Number.isInteger(keepNum) && keepNum >= 2 && keepNum <= 20 ? keepNum : 5;

  const currentLink = `${appRoot}/current`;
  let healthCheck = `test -L ${shellQuote(currentLink)} && test -d ${shellQuote(currentLink)}`;
  if (job.template.slug === "tool-script-linux") {
    healthCheck = `test -L ${shellQuote(currentLink)} && test -x ${shellQuote(`${currentLink}/entrypoint`)}`;
  }

  return { appRoot, serviceName, keepReleases, healthCheck };
}

export function hasUnsafeZipEntries(entries: string[]): string | null {
  for (const raw of entries) {
    const entry = raw.replace(/\r$/, "");
    if (!entry) continue;
    if (entry.includes("\0")) return entry;
    if (entry.startsWith("/") || entry.startsWith("\\")) return entry;
    if (/^[A-Za-z]:/.test(entry)) return entry;
    const normalized = entry.replace(/\\/g, "/");
    const segments = normalized.split("/");
    if (segments.some((seg) => seg === "..")) return entry;
  }
  return null;
}

export function hasUnsafeZipModes(zipInfoOutput: string): string | null {
  for (const raw of zipInfoOutput.split("\n")) {
    const line = raw.replace(/\r$/, "").trim();
    if (!line) continue;
    if (/^[lbcps][rwxstST-]{9}\s/.test(line)) {
      return line.slice(0, 120);
    }
  }
  return null;
}

function parseReleaseIdFromPath(rawTarget: string, releasesDir: string): string | null {
  const trimmed = rawTarget.trim().replace(/\/+$/, "");
  const prefix = `${releasesDir}/`;
  if (!trimmed.startsWith(prefix)) return null;
  const candidate = trimmed.slice(prefix.length).split("/")[0] ?? "";
  return isValidReleaseId(candidate) ? candidate : null;
}

async function execChecked(
  ssh: SshTransport,
  command: string,
  description: string
): Promise<{ stdout: string; stderr: string }> {
  const res = await ssh.exec(command);
  if (res.code !== 0) {
    const detail = res.stderr || res.stdout || `exit code ${res.code}`;
    throw new Error(`${description} failed: ${detail.slice(0, 600)}`);
  }
  return { stdout: res.stdout, stderr: res.stderr };
}

async function restartServiceIfInstalled(
  ssh: SshTransport,
  serviceName: string,
  log: LogFn
): Promise<boolean> {
  const unitFile = `/etc/systemd/system/${serviceName}.service`;
  const check = await ssh.exec(`test -f ${shellQuote(unitFile)}`);
  if (check.code !== 0) {
    log("info", `Systemd unit ${unitFile} not found; skipping service restart.`);
    return false;
  }
  log("info", `Restarting systemd service ${serviceName}.`);
  await execChecked(
    ssh,
    `systemctl daemon-reload && systemctl restart ${shellQuote(serviceName)} && systemctl is-active --quiet ${shellQuote(serviceName)}`,
    `systemctl restart ${serviceName}`
  );
  return true;
}

async function validateZipArchive(
  ssh: SshTransport,
  remoteZipPath: string,
  log: LogFn
): Promise<"unzip" | "python3"> {
  const hasUnzip = await ssh.exec("command -v unzip >/dev/null 2>&1");
  let extractor: "unzip" | "python3";
  if (hasUnzip.code === 0) {
    extractor = "unzip";
    const listing = await execChecked(
      ssh,
      `unzip -Z1 ${shellQuote(remoteZipPath)}`,
      "Inspect ZIP entries"
    );
    const entries = listing.stdout.split("\n").filter((line) => line.length > 0);
    if (entries.length === 0) {
      throw new Error("File ZIP rỗng, không có nội dung để deploy.");
    }
    const unsafe = hasUnsafeZipEntries(entries);
    if (unsafe) {
      throw new Error(`Phát hiện đường dẫn nguy hiểm trong ZIP (Zip Slip): ${unsafe.slice(0, 120)}`);
    }
    const modes = await execChecked(
      ssh,
      `unzip -Z ${shellQuote(remoteZipPath)}`,
      "Inspect ZIP entry modes"
    );
    const unsafeMode = hasUnsafeZipModes(modes.stdout);
    if (unsafeMode) {
      throw new Error(`Phát hiện symlink/file đặc biệt nguy hiểm trong ZIP: ${unsafeMode}`);
    }
    log("info", `ZIP safety check passed (${entries.length} entries, extractor=unzip).`);
    return extractor;
  }

  const hasPy = await ssh.exec("command -v python3 >/dev/null 2>&1");
  if (hasPy.code !== 0) {
    throw new Error("VPS thiếu cả unzip và python3 để kiểm tra/giải nén file ZIP.");
  }
  extractor = "python3";
  const pyCheck =
    "import stat, sys, zipfile; z=zipfile.ZipFile(sys.argv[1]); bad=[i.filename for i in z.infolist() if stat.S_IFMT(i.external_attr>>16) in (stat.S_IFLNK,stat.S_IFIFO,stat.S_IFCHR,stat.S_IFBLK,stat.S_IFSOCK)]; print('SYMLINK:'+bad[0]) if bad else print('\\n'.join(i.filename for i in z.infolist()))";
  const listing = await execChecked(
    ssh,
    `python3 -c ${shellQuote(pyCheck)} ${shellQuote(remoteZipPath)}`,
    "Inspect ZIP entries (python3)"
  );
  if (listing.stdout.startsWith("SYMLINK:")) {
    throw new Error(`Phát hiện symlink/file đặc biệt nguy hiểm trong ZIP: ${listing.stdout.slice(8, 120)}`);
  }
  const entries = listing.stdout.split("\n").filter((line) => line.length > 0);
  if (entries.length === 0) {
    throw new Error("File ZIP rỗng, không có nội dung để deploy.");
  }
  const unsafe = hasUnsafeZipEntries(entries);
  if (unsafe) {
    throw new Error(`Phát hiện đường dẫn nguy hiểm trong ZIP (Zip Slip): ${unsafe.slice(0, 120)}`);
  }
  log("info", `ZIP safety check passed (${entries.length} entries, extractor=python3).`);
  return extractor;
}

async function extractZipSandboxed(
  ssh: SshTransport,
  extractor: "unzip" | "python3",
  remoteZipPath: string,
  extractDir: string,
  releaseDir: string,
  log: LogFn
): Promise<void> {
  await execChecked(ssh, `rm -rf ${shellQuote(extractDir)} && mkdir -p ${shellQuote(extractDir)}`, "Prepare sandbox extract directory");
  if (extractor === "unzip") {
    await execChecked(
      ssh,
      `unzip -oq ${shellQuote(remoteZipPath)} -d ${shellQuote(extractDir)}`,
      "Extract ZIP archive"
    );
  } else {
    await execChecked(
      ssh,
      `python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' ${shellQuote(remoteZipPath)} ${shellQuote(extractDir)}`,
      "Extract ZIP archive (python3)"
    );
  }

  const symlinkScan = await execChecked(
    ssh,
    `find ${shellQuote(extractDir)} \\( -type l -o \\( -not -type f -not -type d \\) \\) -print | head -n 5`,
    "Scan extracted ZIP for symlinks"
  );
  if (symlinkScan.stdout.trim().length > 0) {
    throw new Error(`Phát hiện symlink hoặc file đặc biệt sau khi giải nén ZIP: ${symlinkScan.stdout.trim().slice(0, 120)}`);
  }
  log("info", "Post-extraction symlink scan passed.");
  await execChecked(
    ssh,
    `rm -rf ${shellQuote(releaseDir)} && mv ${shellQuote(extractDir)} ${shellQuote(releaseDir)}`,
    "Promote validated release directory"
  );
}

async function pruneOldReleases(
  ssh: SshTransport,
  releasesDir: string,
  keepCount: number,
  protectedIds: Set<string>,
  log: LogFn
): Promise<void> {
  const listed = await ssh.exec(`ls -1r ${shellQuote(releasesDir)} 2>/dev/null || true`);
  const valid = listed.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((id) => isValidReleaseId(id));

  const toDelete = valid.filter((id, idx) => idx >= keepCount && !protectedIds.has(id));
  for (const id of toDelete) {
    const dir = `${releasesDir}/${id}`;
    await ssh.exec(`rm -rf ${shellQuote(dir)}`);
  }
  if (toDelete.length > 0) {
    log("info", `Pruned ${toDelete.length} old release(s).`);
  }
}

export async function executeTemplateDeploy(params: {
  job: ClaimedJob;
  localArtifactPath: string;
  ssh: SshTransport;
  log: LogFn;
  checkCancelled: () => void;
  now?: Date;
}): Promise<DeployExecutionResult> {
  const { job, localArtifactPath, ssh, log, checkCancelled } = params;
  if (!job.artifact) {
    throw new DeployError("Thiếu thông tin artifact để deploy.");
  }

  const slug = job.template.slug;
  if (slug !== "game-zip-linux" && slug !== "tool-script-linux") {
    throw new DeployError(`Template chưa được hỗ trợ bởi Linux runner: ${slug}`);
  }

  const manifest = resolveTemplateManifest(job);
  const releasesDir = `${manifest.appRoot}/releases`;
  const currentLink = `${manifest.appRoot}/current`;
  const releaseId = makeReleaseId(job.id, params.now);
  const stagingDir = `${manifest.appRoot}/staging/${releaseId}`;
  const releaseDir = `${releasesDir}/${releaseId}`;
  const safeFileName = sanitizeRemoteFileName(job.artifact.file_name);
  const remoteArtifactPath = `${stagingDir}/${safeFileName}`;

  if (slug === "game-zip-linux" && !isZipFile(safeFileName)) {
    throw new DeployError("Template game-zip-linux yêu cầu artifact có đuôi .zip", { releaseId });
  }

  let previousReleaseId: string | null = null;
  let switched = false;

  try {
    checkCancelled();
    const prevRes = await ssh.exec(`readlink -f ${shellQuote(currentLink)} 2>/dev/null || true`);
    previousReleaseId = parseReleaseIdFromPath(prevRes.stdout, releasesDir);
    if (previousReleaseId) {
      log("info", `Detected active release: ${previousReleaseId}`);
    }

    log("info", `Preparing directories for release ${releaseId}.`);
    await execChecked(
      ssh,
      `mkdir -p ${shellQuote(stagingDir)} ${shellQuote(releaseDir)}`,
      "Create staging and release directories"
    );

    checkCancelled();
    log("info", `Uploading artifact ${safeFileName} via SFTP.`);
    await ssh.uploadFile(localArtifactPath, remoteArtifactPath);

    const hashRes = await execChecked(
      ssh,
      `test -s ${shellQuote(remoteArtifactPath)} && sha256sum ${shellQuote(remoteArtifactPath)}`,
      "Verify uploaded artifact"
    );
    const sha256 = hashRes.stdout.split(/\s+/)[0] || "";
    log("info", `Artifact uploaded (sha256=${sha256.slice(0, 16)}...).`);

    checkCancelled();
    const extractDir = `${stagingDir}/extracted`;
    if (slug === "game-zip-linux") {
      const extractor = await validateZipArchive(ssh, remoteArtifactPath, log);
      await extractZipSandboxed(ssh, extractor, remoteArtifactPath, extractDir, releaseDir, log);
      await execChecked(
        ssh,
        `chmod -R u+rwX,go+rX ${shellQuote(releaseDir)} && (test -f ${shellQuote(`${releaseDir}/entrypoint`)} && chmod +x ${shellQuote(`${releaseDir}/entrypoint`)} || true) && (test -f ${shellQuote(`${releaseDir}/start.sh`)} && chmod +x ${shellQuote(`${releaseDir}/start.sh`)} || true)`,
        "Set permissions for game release"
      );
    } else {
      if (isZipFile(safeFileName)) {
        const extractor = await validateZipArchive(ssh, remoteArtifactPath, log);
        await extractZipSandboxed(ssh, extractor, remoteArtifactPath, extractDir, releaseDir, log);
        await execChecked(
          ssh,
          `chmod -R u+rwX,go+rX ${shellQuote(releaseDir)} && if [ ! -e ${shellQuote(`${releaseDir}/entrypoint`)} ] && [ -f ${shellQuote(`${releaseDir}/entrypoint.sh`)} ]; then ln -sfn entrypoint.sh ${shellQuote(`${releaseDir}/entrypoint`)}; fi && if [ -f ${shellQuote(`${releaseDir}/entrypoint`)} ]; then chmod +x ${shellQuote(`${releaseDir}/entrypoint`)}; fi`,
          "Prepare tool release entrypoint"
        );
      } else {
        const destFile = `${releaseDir}/${safeFileName}`;
        const entrypointFile = `${releaseDir}/entrypoint`;
        await execChecked(
          ssh,
          `cp ${shellQuote(remoteArtifactPath)} ${shellQuote(destFile)} && cp ${shellQuote(remoteArtifactPath)} ${shellQuote(entrypointFile)} && chmod 755 ${shellQuote(destFile)} ${shellQuote(entrypointFile)}`,
          "Install tool script entrypoint"
        );
      }
    }

    checkCancelled();
    log("info", `Switching current symlink to release ${releaseId}.`);
    await execChecked(
      ssh,
      `ln -sfn ${shellQuote(releaseDir)} ${shellQuote(currentLink)}`,
      "Atomic symlink switch"
    );
    switched = true;

    const serviceRestarted = await restartServiceIfInstalled(ssh, manifest.serviceName, log);
    log("info", "Running template health check.");
    await execChecked(ssh, manifest.healthCheck, "Template health check");

    await ssh.exec(`rm -rf ${shellQuote(stagingDir)}`);
    const protectedIds = new Set<string>([releaseId]);
    if (previousReleaseId) protectedIds.add(previousReleaseId);
    await pruneOldReleases(ssh, releasesDir, manifest.keepReleases, protectedIds, log);

    return {
      releaseId,
      previousReleaseId,
      sha256,
      serviceRestarted,
      healthCheckOk: true,
    };
  } catch (err) {
    if (err instanceof Error && err.name === "CancelledError") {
      await ssh.exec(`rm -rf ${shellQuote(stagingDir)}`).catch(() => {});
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    await ssh.exec(`rm -rf ${shellQuote(stagingDir)}`).catch(() => {});

    let autoRolledBack = false;
    if (switched && previousReleaseId) {
      log("warn", `Health/service step failed; attempting auto-rollback to ${previousReleaseId}.`);
      try {
        const prevDir = `${releasesDir}/${previousReleaseId}`;
        await execChecked(
          ssh,
          `test -d ${shellQuote(prevDir)} && ln -sfn ${shellQuote(prevDir)} ${shellQuote(currentLink)}`,
          "Auto-rollback symlink switch"
        );
        await restartServiceIfInstalled(ssh, manifest.serviceName, log).catch(() => false);
        autoRolledBack = true;
        log("info", `Auto-rollback to ${previousReleaseId} completed.`);
      } catch (rbErr) {
        const rbMsg = rbErr instanceof Error ? rbErr.message : String(rbErr);
        log("error", `Auto-rollback failed: ${rbMsg}`);
      }
    }

    throw new DeployError(message, {
      releaseId,
      previousReleaseId,
      autoRolledBack,
    });
  }
}

export async function executeTemplateRollback(params: {
  job: ClaimedJob;
  ssh: SshTransport;
  log: LogFn;
  checkCancelled: () => void;
}): Promise<RollbackExecutionResult> {
  const { job, ssh, log, checkCancelled } = params;
  const manifest = resolveTemplateManifest(job);
  const releasesDir = `${manifest.appRoot}/releases`;
  const currentLink = `${manifest.appRoot}/current`;

  checkCancelled();
  let targetReleaseId: string | null = isValidReleaseId(job.previous_release_id)
    ? job.previous_release_id
    : null;

  if (!targetReleaseId) {
    const listed = await ssh.exec(`ls -1r ${shellQuote(releasesDir)} 2>/dev/null || true`);
    const candidates = listed.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((id) => isValidReleaseId(id) && id !== job.release_id);
    targetReleaseId = candidates[0] ?? null;
  }

  if (!targetReleaseId) {
    throw new DeployError("Không tìm thấy release trước đó để rollback.", {
      releaseId: job.release_id,
      previousReleaseId: job.previous_release_id,
    });
  }

  const targetDir = `${releasesDir}/${targetReleaseId}`;
  log("info", `Verifying rollback target release ${targetReleaseId}.`);
  await execChecked(ssh, `test -d ${shellQuote(targetDir)}`, "Verify rollback target directory");

  checkCancelled();
  log("info", `Switching current symlink back to ${targetReleaseId}.`);
  await execChecked(
    ssh,
    `ln -sfn ${shellQuote(targetDir)} ${shellQuote(currentLink)}`,
    "Rollback symlink switch"
  );

  const serviceRestarted = await restartServiceIfInstalled(ssh, manifest.serviceName, log);
  log("info", "Running post-rollback health check.");
  await execChecked(ssh, manifest.healthCheck, "Post-rollback health check");

  return {
    rolledBackTo: targetReleaseId,
    previousReleaseId: job.release_id,
    serviceRestarted,
    healthCheckOk: true,
  };
}
