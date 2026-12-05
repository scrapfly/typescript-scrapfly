// Pins each dependency of a deno.json import map or a package.json to the lowest version its range allows.
//
//   deno run --allow-read --allow-write scripts/pin-lowest.ts deno.json
//   deno run --allow-read --allow-write scripts/pin-lowest.ts npm-test/package.json

const RANGE = /^[\^~]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const REGISTRY_SPECIFIER = /^((?:npm|jsr):(?:@[^/@]+\/)?[^/@]+)(?:@(.+))?$/;

/** The lowest version of a caret, tilde or exact range; any other range is refused. */
export function lowestOf(range: string): string {
  const match = RANGE.exec(range);
  if (match === null) {
    throw new Error(`${range}: only ^X.Y.Z, ~X.Y.Z or X.Y.Z name the lowest version`);
  }
  return match[1];
}

/** An npm: or jsr: specifier pinned to the lowest version it allows; a path or a URL is returned as it is. */
export function pinnedSpecifier(specifier: string): string {
  const match = REGISTRY_SPECIFIER.exec(specifier);
  if (match === null) {
    return specifier;
  }
  if (match[2] === undefined) {
    throw new Error(`${specifier}: a specifier without a version has no lowest version`);
  }
  return `${match[1]}@${lowestOf(match[2])}`;
}

/** Rewrites a package.json's dependencies and devDependencies, or a deno.json's imports, to the lowest versions they allow. */
export function pinManifest(file: string): void {
  const manifest = JSON.parse(Deno.readTextFileSync(file));
  if (file.endsWith('package.json')) {
    for (const field of ['dependencies', 'devDependencies']) {
      for (const [name, range] of Object.entries<string>(manifest[field] ?? {})) {
        manifest[field][name] = lowestOf(range);
      }
    }
  } else {
    for (const [name, specifier] of Object.entries<string>(manifest.imports ?? {})) {
      manifest.imports[name] = pinnedSpecifier(specifier);
    }
  }
  Deno.writeTextFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
  console.log(
    `${file}: ${JSON.stringify(manifest.imports ?? { ...manifest.dependencies, ...manifest.devDependencies })}`,
  );
}

if (import.meta.main) {
  Deno.args.forEach(pinManifest);
}
