// Release consistency: manifest, versions.json and package.json name the same version.
import fs from 'node:fs';
const read = (f) => JSON.parse(fs.readFileSync(new URL('../' + f, import.meta.url)));
const manifest = read('manifest.json');
const versions = read('versions.json');
const pkg = read('package.json');
const errs = [];
if (pkg.version !== manifest.version) errs.push(`package.json ${pkg.version} != manifest ${manifest.version}`);
if (versions[manifest.version] !== manifest.minAppVersion) errs.push(`versions.json[${manifest.version}] != minAppVersion ${manifest.minAppVersion}`);
if (errs.length) { console.error(errs.join('\n')); process.exit(1); }
console.log(`ok ${manifest.id} ${manifest.version} (min app ${manifest.minAppVersion})`);
