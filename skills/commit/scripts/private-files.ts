import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { requireThat } from "./local-git.ts";

export type Identity = {
  dev: string;
  ino: string;
  bytes: number;
  digest: string;
};
export type Reference = {
  directory: string;
  dev: string;
  ino: string;
  run: string;
  repository: string;
  files: Record<string, Identity>;
};
function outside(repository: string, path: string): boolean {
  const pathFromRepository = relative(repository, path);
  return (
    pathFromRepository === ".." ||
    pathFromRepository.startsWith(`..${sep}`) ||
    isAbsolute(pathFromRepository)
  );
}
// Windows has no POSIX mode or uid: privacy is the owner and DACL of each entry.
async function loadWindowsAcl() {
  const { dlopen, ptr, read } = await import("bun:ffi");
  // Handles and returned pointers are u64; "ptr" fails for them on Bun 1.3.0.
  const advapi = dlopen("advapi32.dll", {
    OpenProcessToken: { args: ["u64", "u32", "ptr"], returns: "i32" },
    GetTokenInformation: {
      args: ["u64", "u32", "ptr", "u32", "ptr"],
      returns: "i32",
    },
    ConvertStringSecurityDescriptorToSecurityDescriptorW: {
      args: ["ptr", "u32", "ptr", "ptr"],
      returns: "i32",
    },
    GetNamedSecurityInfoW: {
      args: ["ptr", "u32", "u32", "ptr", "ptr", "ptr", "ptr", "ptr"],
      returns: "u32",
    },
    EqualSid: { args: ["u64", "ptr"], returns: "i32" },
  }).symbols;
  const kernel = dlopen("kernel32.dll", {
    GetCurrentProcess: { args: [], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
    CreateDirectoryW: { args: ["ptr", "ptr"], returns: "i32" },
    LocalFree: { args: ["u64"], returns: "u64" },
  }).symbols;
  const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

  // TOKEN_USER starts with a pointer to the SID stored later in the same buffer.
  const token = new BigUint64Array(1);
  requireThat(
    advapi.OpenProcessToken(kernel.GetCurrentProcess(), 0x0008, token) !== 0,
    "private_permissions_failed",
  );
  const user = new BigUint64Array(16);
  let userRead: number | bigint;
  try {
    userRead = advapi.GetTokenInformation(
      token[0],
      1,
      user,
      user.byteLength,
      new Uint32Array(1),
    );
  } finally {
    kernel.CloseHandle(token[0]);
  }
  const sidOffset = Number(user[0]) - ptr(user);
  const userBytes = Buffer.from(user.buffer);
  requireThat(
    userRead !== 0 &&
      sidOffset > 0 &&
      sidOffset + 8 <= userBytes.length &&
      sidOffset + 8 + 4 * userBytes[sidOffset + 1] <= userBytes.length,
    "private_permissions_failed",
  );
  const sid = Buffer.from(
    userBytes.subarray(sidOffset, sidOffset + 8 + 4 * userBytes[sidOffset + 1]),
  );
  const sidText = [
    "S",
    sid[0],
    sid.readUIntBE(2, 6),
    ...Array.from({ length: sid[1] }, (_, at) => sid.readUInt32LE(8 + 4 * at)),
  ].join("-");

  return {
    // Fails if the name exists. Owner is this user; the protected DACL grants only this user.
    createDirectory(path: string): boolean {
      const descriptor = new BigUint64Array(1);
      if (
        advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW(
          wide(`O:${sidText}D:P(A;OICI;FA;;;${sidText})`),
          1,
          descriptor,
          null,
        ) === 0
      )
        return false;
      try {
        // SECURITY_ATTRIBUTES: nLength, lpSecurityDescriptor, bInheritHandle.
        const attributes = new BigUint64Array(3);
        new Uint32Array(attributes.buffer)[0] = attributes.byteLength;
        attributes[1] = descriptor[0];
        return kernel.CreateDirectoryW(wide(path), attributes) !== 0;
      } finally {
        kernel.LocalFree(descriptor[0]);
      }
    },
    // Owner is this user and every DACL entry is an allow entry for this user.
    selfOnly(path: string): boolean {
      const owner = new BigUint64Array(1);
      const dacl = new BigUint64Array(1);
      const descriptor = new BigUint64Array(1);
      // SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION.
      if (
        advapi.GetNamedSecurityInfoW(
          wide(path),
          1,
          0x1 | 0x4,
          owner,
          null,
          dacl,
          null,
          descriptor,
        ) !== 0
      )
        return false;
      try {
        if (owner[0] === 0n || dacl[0] === 0n) return false;
        if (advapi.EqualSid(owner[0], sid) === 0) return false;
        const acl = Number(dacl[0]);
        const size = read.u16(acl, 2);
        const count = read.u16(acl, 4);
        if (count === 0) return false;
        let at = 8;
        for (let entry = 0; entry < count; entry++) {
          // ACE header (type, flags, size), access mask, then the SID.
          if (at + 16 > size) return false;
          const length = read.u16(acl, at + 2);
          if (
            length < 16 ||
            at + length > size ||
            read.u8(acl, at) !== 0 ||
            advapi.EqualSid(dacl[0] + BigInt(at + 8), sid) === 0
          )
            return false;
          at += length;
        }
        return true;
      } finally {
        kernel.LocalFree(descriptor[0]);
      }
    },
  };
}
// A failed load leaves this null, and every Windows privacy check then fails.
const windowsAcl =
  process.platform === "win32"
    ? await loadWindowsAcl().catch(() => null)
    : null;
export function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
export function object(value: unknown): Record<string, unknown> {
  requireThat(
    value !== null && typeof value === "object" && !Array.isArray(value),
    "invalid_input",
  );
  return value as Record<string, unknown>;
}
export function reference(value: unknown, repository: string): Reference {
  const ref = object(value);
  requireThat(
    typeof ref.directory === "string" &&
      isAbsolute(ref.directory) &&
      typeof ref.run === "string" &&
      ref.repository === repository &&
      typeof ref.dev === "string" &&
      /^\d+$/.test(ref.dev) &&
      typeof ref.ino === "string" &&
      /^\d+$/.test(ref.ino),
    "invalid_reference",
  );
  requireThat(
    outside(repository, ref.directory),
    "private_directory_in_repository",
  );
  object(ref.files);
  const result = ref as Reference;
  checkDirectory(result);
  for (const name of Object.keys(result.files)) readOwned(result, name);
  return result;
}
function checkDirectory(ref: Reference) {
  const info = lstatSync(ref.directory, { bigint: true });
  requireThat(
    info.isDirectory() &&
      !info.isSymbolicLink() &&
      (process.platform === "win32"
        ? windowsAcl?.selfOnly(ref.directory) === true
        : Number(info.uid) === process.getuid?.() &&
          (Number(info.mode) & 0o777) === 0o700) &&
      String(info.dev) === ref.dev &&
      String(info.ino) === ref.ino &&
      realpathSync(ref.directory) === ref.directory,
    "private_directory_changed",
  );
}
export function createPrivate(repository: string): Reference {
  const parent = realpathSync(tmpdir());
  requireThat(outside(repository, parent), "private_directory_in_repository");
  if (process.platform === "win32") {
    const directory = join(parent, `pi-commit-${randomUUID()}`);
    requireThat(
      windowsAcl?.createDirectory(directory) === true &&
        windowsAcl.selfOnly(directory),
      "private_permissions_failed",
    );
    const info = lstatSync(directory, { bigint: true });
    return {
      directory,
      dev: String(info.dev),
      ino: String(info.ino),
      run: randomUUID(),
      repository,
      files: {},
    };
  }
  const directory = mkdtempSync(join(parent, "pi-commit-"), {
    encoding: "utf8",
  });
  // umask may remove permissions, never rely on it to add privacy.
  const info = lstatSync(directory, { bigint: true });
  requireThat(
    (Number(info.mode) & 0o777) === 0o700,
    "private_permissions_failed",
  );
  return {
    directory,
    dev: String(info.dev),
    ino: String(info.ino),
    run: randomUUID(),
    repository,
    files: {},
  };
}
export function save(ref: Reference, name: string, bytes: Buffer): void {
  checkDirectory(ref);
  requireThat(
    basename(name) === name && !ref.files[name],
    "invalid_private_name",
  );
  // Numeric open flags fail on Bun 1.3.0 for Windows; "wx" is exclusive there too.
  // The new file inherits the private directory's DACL.
  const fd =
    process.platform === "win32"
      ? openSync(join(ref.directory, name), "wx")
      : openSync(
          join(ref.directory, name),
          constants.O_WRONLY |
            constants.O_CREAT |
            constants.O_EXCL |
            constants.O_NOFOLLOW,
          0o600,
        );
  try {
    writeFileSync(fd, bytes);
    const info = fstatSync(fd, { bigint: true });
    requireThat(
      info.isFile() &&
        (process.platform === "win32"
          ? windowsAcl?.selfOnly(join(ref.directory, name)) === true
          : Number(info.uid) === process.getuid?.() &&
            (Number(info.mode) & 0o777) === 0o600),
      "private_permissions_failed",
    );
    ref.files[name] = {
      dev: String(info.dev),
      ino: String(info.ino),
      bytes: bytes.length,
      digest: digest(bytes),
    };
  } finally {
    closeSync(fd);
  }
}
export function readOwned(ref: Reference, name: string): Buffer {
  checkDirectory(ref);
  requireThat(
    basename(name) === name && Object.hasOwn(ref.files, name),
    "unknown_private_file",
  );
  const expected = ref.files[name];
  // Windows has no O_NOFOLLOW; reject a link before opening it.
  requireThat(
    process.platform !== "win32" ||
      !lstatSync(join(ref.directory, name)).isSymbolicLink(),
    "private_file_changed",
  );
  const fd = openSync(
    join(ref.directory, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(fd, { bigint: true });
    requireThat(
      info.isFile() &&
        (process.platform === "win32"
          ? windowsAcl?.selfOnly(join(ref.directory, name)) === true
          : Number(info.uid) === process.getuid?.() &&
            (Number(info.mode) & 0o777) === 0o600) &&
        String(info.dev) === expected.dev &&
        String(info.ino) === expected.ino,
      "private_file_changed",
    );
    const bytes = readFileSync(fd);
    requireThat(
      bytes.length === expected.bytes && digest(bytes) === expected.digest,
      "private_file_changed",
    );
    return bytes;
  } finally {
    closeSync(fd);
  }
}
export function removeOwned(ref: Reference, name: string): void {
  readOwned(ref, name);
  const info = lstatSync(join(ref.directory, name), { bigint: true });
  requireThat(
    String(info.dev) === ref.files[name].dev &&
      String(info.ino) === ref.files[name].ino,
    "private_file_changed",
  );
  unlinkSync(join(ref.directory, name));
  delete ref.files[name];
}
export function cleanup(ref: Reference): {
  complete: boolean;
  remaining: string[];
} {
  const remaining: string[] = [];
  for (const name of Object.keys(ref.files)) {
    try {
      removeOwned(ref, name);
    } catch {
      remaining.push(name);
    }
  }
  try {
    checkDirectory(ref);
    rmdirSync(ref.directory);
  } catch {
    remaining.push(ref.directory);
  }
  return { complete: remaining.length === 0, remaining };
}
export function saveJson(ref: Reference, name: string, value: unknown): void {
  save(
    ref,
    name,
    Buffer.from(
      JSON.stringify({ run: ref.run, repository: ref.repository, value }),
    ),
  );
}
export function readJson<T>(ref: Reference, name: string): T {
  const data = object(JSON.parse(readOwned(ref, name).toString()));
  requireThat(
    data.run === ref.run && data.repository === ref.repository,
    "private_run_mismatch",
  );
  return data.value as T;
}
