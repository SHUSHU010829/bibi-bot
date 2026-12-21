import { readdirSync } from "fs";
import { join } from "path";
import { isModuleFile } from "./moduleFiles";

export = (directory: string, foldersOnly = false): string[] => {
  const filesNames: string[] = [];

  const files = readdirSync(directory, { withFileTypes: true });

  for (const file of files) {
    const filePath = join(directory, file.name);

    if (foldersOnly) {
      if (file.isDirectory()) {
        filesNames.push(filePath);
      }
    } else {
      if (file.isFile() && isModuleFile(file.name)) {
        filesNames.push(filePath);
      }
    }
  }

  return filesNames;
};
