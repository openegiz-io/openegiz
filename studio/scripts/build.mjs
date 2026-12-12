import { readFile, writeFile } from 'node:fs/promises';
import { build } from 'vite';

// The normal site can cache fonts and JS independently. The portable build
// also runs from file://, including on a workstation without Node or Docker.
await build({
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'canvas',
              test: /node_modules\/(@xyflow|d3-|zustand|classcat)/,
              priority: 2,
            },
            { name: 'vendor', test: /node_modules/ },
          ],
        },
      },
    },
  },
});
const dependencies = [
  '@xyflow/react',
  '@xyflow/system',
  'classcat',
  'zustand',
  'd3-color',
  'd3-dispatch',
  'd3-drag',
  'd3-ease',
  'd3-interpolate',
  'd3-selection',
  'd3-timer',
  'd3-transition',
  'd3-zoom',
  'react',
  'react-dom',
  'scheduler',
  'lucide-react',
  'zod',
  'papaparse',
  '@dagrejs/dagre',
  '@dagrejs/graphlib',
  '@fontsource-variable/inter',
];
const notices = await Promise.all(
  dependencies.map(async (name) => {
    const path = 'node_modules/' + name;
    const { version } = JSON.parse(await readFile(path + '/package.json', 'utf8'));
    const file = name === 'classcat' ? 'LICENSE.md' : 'LICENSE';
    const licensePath = path + '/' + file;
    return name + ' ' + version + '\n\n' + (await readFile(licensePath, 'utf8'));
  }),
);
const license = 'OpenEgiz Studio\n\n' + (await readFile('../LICENSE', 'utf8')) + '\n' + notices.join('\n\n');
await writeFile('dist/LICENSES.txt', license);

const output = await build({
  logLevel: 'error',
  build: { write: false, assetsInlineLimit: Number.MAX_SAFE_INTEGER, cssCodeSplit: false },
});
const files = output.output;
const scripts = files.filter((item) => item.type === 'chunk');
const styles = files.filter((item) => item.fileName.endsWith('.css'));
if (scripts.length !== 1 || styles.length !== 1 || files.length !== 3) {
  throw new Error('Portable Studio requires one script and one stylesheet with inlined assets.');
}
const inline = (text) => text.replaceAll(/<\/script/gi, '<\\/script');
const template = await readFile('index.html', 'utf8');
const html = template
  .replace('</head>', () => '<style>' + styles[0].source + '</style></head>')
  .replace(
    '<script type="module" src="/src/main.tsx"></script>',
    () =>
      '<script type="text/plain" id="licenses">' +
      inline(license) +
      '</script>\n' +
      '<script type="module">' +
      inline(scripts[0].code) +
      '</script>',
  );
if (html.includes('src="/src/main.tsx"')) throw new Error('Portable entry was not replaced');
await writeFile('dist/OpenEgiz-Studio.html', html);
console.log('Portable Studio (no server needed) · dist/OpenEgiz-Studio.html');

await writeFile(
  'dist/OpenEgiz-Twin-Builder.html',
  html.replace('<html lang="en">', '<html lang="en" data-view="twin">'),
);
await writeFile(
  'dist/OpenEgiz-Physics.html',
  html.replace('<html lang="en">', '<html lang="en" data-view="physics">'),
);
