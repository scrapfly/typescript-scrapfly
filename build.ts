// Builds the npm package from the Deno source with dnt.
//
//   deno run -A build.ts                          the package npm publishes, in ./npm
//   deno run -A build.ts node [lowest|highest]    the package with its tests, in ./npm-test, tested with Node
//   deno run -A build.ts bun [lowest|highest]     the same, tested with Bun
//
// lowest installs each npm dependency at the lowest version its range allows, highest (the default) at the newest.
// `deno task pin-lowest` pins deno.json's imports the same way.
import { build, emptyDir } from '@deno/dnt';
import { pinManifest } from './scripts/pin-lowest.ts';

const [runtime, dependencies] = Deno.args;
if (runtime !== undefined && runtime !== 'node' && runtime !== 'bun') {
  throw new Error(`${runtime}: the runtime is node or bun`);
}
if (dependencies !== undefined && dependencies !== 'lowest' && dependencies !== 'highest') {
  throw new Error(`${dependencies}: the dependencies are lowest or highest`);
}
const testing = runtime !== undefined;
const packageManager = runtime === 'bun' ? 'bun' : 'npm';
const outDir = testing ? './npm-test' : './npm';
await emptyDir(outDir);

const { version, description } = JSON.parse(Deno.readTextFileSync('deno.json'));

await build({
  entryPoints: ['./src/main.ts'],
  outDir,
  importMap: 'deno.json',
  // The test package shims Deno in its test files only; the published package shims it in the library too.
  shims: {
    deno: testing ? 'dev' : true,
  },
  test: testing,
  // Every test but the docs check, which reads the repository's README, examples and source.
  testPattern: '__tests__/**/!(docs_exports).test.ts',
  // The test package runs the tests as ES modules, without type-checking.
  typeCheck: testing ? false : 'single',
  scriptModule: testing ? false : 'cjs',
  declaration: testing ? false : 'inline',
  // postBuild installs the test package with the package manager of the runtime under test.
  skipNpmInstall: testing,
  packageManager,
  package: {
    name: 'scrapfly-sdk',
    version: version,
    description: description,
    license: 'BSD',
    // The test package leaves the type unset for dnt's CommonJS test runner.
    type: testing ? undefined : 'module',
    keywords: ['web scraping', 'scrapfly', 'api', 'sdk'],
    repository: {
      type: 'git',
      url: 'git+https://github.com/scrapfly/typescript-scrapfly.git',
    },
    bugs: {
      url: 'https://github.com/scrapfly/typescript-scrapfly/issues',
    },
    homepage: 'https://scrapfly.io/',
    main: './esm/main.js',
    types: './esm/main.d.ts',
    engines: {
      node: '>=22',
    },
    // What npm publishes besides package.json, README.md and LICENSE.
    files: ['esm/', 'script/', 'src/', 'CHANGELOG.md'],
    scripts: runtime === 'bun' ? { test: 'bun test_runner.js' } : undefined,
    devDependencies: {
      '@types/express': '^4.17.21',
    },
  },
  postBuild: async () => {
    for (const file of ['LICENSE', 'README.md', 'CHANGELOG.md']) {
      Deno.copyFileSync(file, `${outDir}/${file}`);
    }
    if (!testing) {
      return;
    }
    // dnt's test runner runs each test file from esm/, where the tests read their fixtures.
    Deno.mkdirSync(`${outDir}/esm/__tests__/data`, { recursive: true });
    for (const { name } of Deno.readDirSync('__tests__/data')) {
      Deno.copyFileSync(`__tests__/data/${name}`, `${outDir}/esm/__tests__/data/${name}`);
    }
    if (dependencies === 'lowest') {
      pinManifest(`${outDir}/package.json`);
    }
    const install = new Deno.Command(packageManager, { args: ['install'], cwd: outDir });
    if (!(await install.spawn().status).success) {
      throw new Error(`${packageManager} install failed`);
    }
  },
});

Deno.exit();
