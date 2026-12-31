// Keeps item stats on the server's disk between restarts.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

export function itemFiles(dir) {
  const file = (id) => `${dir}/item-${id}.json`;
  return {
    read: async (id) => JSON.parse(await readFile(file(id), 'utf8')),
    write: async (id, saved) => {
      await mkdir(dir, { recursive: true });
      await writeFile(file(id), JSON.stringify(saved));
    },
  };
}
