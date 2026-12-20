// tsc only compiles TypeScript; the SQL migrations have to travel with the build.
import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('dist/src/db/migrations', { recursive: true });
cpSync('src/db/migrations', 'dist/src/db/migrations', { recursive: true });
mkdirSync('dist/src/modules/alex', { recursive: true });
cpSync('src/modules/alex/tool-catalog.json', 'dist/src/modules/alex/tool-catalog.json');   // the Alex tool catalog is read at start-up
console.log('migrations copied to dist/src/db/migrations');
