import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),plist=require('plist');
const original={CFBundleName:'По пути',CFBundleVersion:'12',flags:[true,false],count:2};
assert.deepEqual(plist.parse(plist.build(original)),original);
const imported=plist.__esModule?plist:{default:plist};
assert.deepEqual(imported.default.parse(plist.build(original)),original);
console.log('PASS: patched plist preserves Capacitor CommonJS/named/default XML parse/build interfaces');
