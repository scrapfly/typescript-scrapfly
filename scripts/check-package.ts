// Lists what JSR and npm would publish and fails when either holds a file other than the library, its manifest, its
// README, LICENSE and CHANGELOG (a test, a workflow, a development config), or lacks one of those documents. Fails too
// when the npm package depends on a package that deno.json does not import from npm.
//
//   deno task build-npm && deno task check-package

const DOCUMENTS = ['README.md', 'LICENSE', 'CHANGELOG.md'];
const TEST = /(^|\/)__tests__\/|[._]test\.[cm]?[jt]sx?$|(^|\/)test_runner\.js$/;

async function run(command: string, args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  const output = await new Deno.Command(command, { args, cwd }).output();
  const stdout = new TextDecoder().decode(output.stdout);
  const stderr = new TextDecoder().decode(output.stderr);
  if (!output.success) {
    throw new Error(`${command} ${args.join(' ')} failed:\n${stdout}${stderr}`);
  }
  return { stdout, stderr };
}

const root = new URL(`file://${Deno.cwd()}/`).href;
const jsrDryRun = await run('deno', ['publish', '--dry-run', '--allow-dirty'], '.');
const [npmPack] = JSON.parse((await run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], 'npm')).stdout);
const payloads = [
  {
    name: 'JSR',
    files: [...(jsrDryRun.stdout + jsrDryRun.stderr).matchAll(/^\s+(file:\/\/\S+)/gm)].map((match) =>
      match[1].slice(root.length)
    ),
    manifest: 'deno.json',
    library: /^src\/.+\.ts$/,
  },
  {
    name: 'npm',
    files: npmPack.files.map((file: { path: string }) => file.path) as string[],
    manifest: 'package.json',
    library: /^(esm|script)\/.+\.(js|d\.ts|d\.ts\.map)$|^(esm|script)\/package\.json$|^src\/.+\.ts$/,
  },
];

let failed = false;
for (const { name, files, manifest, library } of payloads) {
  console.log(`${name} publishes ${files.length} files:\n${files.map((file) => `  ${file}`).join('\n')}`);
  const strays = files.filter((file) =>
    TEST.test(file) || (file !== manifest && !DOCUMENTS.includes(file) && !library.test(file))
  );
  const missing = [manifest, ...DOCUMENTS].filter((file) => !files.includes(file));
  if (strays.length > 0 || missing.length > 0) {
    console.error(
      [
        `${name} payload:`,
        ...strays.map((file) => `  ${file}: not part of the library`),
        ...missing.map((file) => `  ${file}: missing`),
      ].join('\n'),
    );
    failed = true;
  }
}
const { imports } = JSON.parse(Deno.readTextFileSync('deno.json'));
const { dependencies } = JSON.parse(Deno.readTextFileSync('npm/package.json'));
const added = Object.keys(dependencies).filter((name) => !imports[name]?.startsWith('npm:'));
if (added.length > 0) {
  console.error(`npm dependencies that deno.json does not import from npm: ${added.join(', ')}`);
  failed = true;
}
if (failed) {
  Deno.exit(1);
}
