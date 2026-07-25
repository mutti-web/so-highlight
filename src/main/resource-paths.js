const fs = require('node:fs');
const path = require('node:path');

function binaryName(name, platform = process.platform) {
  return platform === 'win32' ? `${name}.exe` : name;
}

function resolveBundledBinary({
  name,
  isPackaged,
  resourcesPath,
  projectRoot,
  platform = process.platform,
}) {
  const basePath = isPackaged
    ? path.join(resourcesPath, 'ffmpeg')
    : path.join(projectRoot, 'resources', 'ffmpeg');
  const binaryPath = path.join(basePath, binaryName(name, platform));

  return {
    path: binaryPath,
    exists: fs.existsSync(binaryPath),
    source: 'bundled',
  };
}

function resolvePathBinary(name, {
  platform = process.platform,
  pathEnv = process.env.PATH || '',
} = {}) {
  const delimiter = platform === 'win32' ? ';' : ':';
  const fileName = binaryName(name, platform);
  for (const directory of pathEnv.split(delimiter)) {
    if (!directory) {
      continue;
    }
    const candidate = path.join(directory, fileName);
    if (fs.existsSync(candidate)) {
      return {
        path: candidate,
        exists: true,
        source: 'path',
      };
    }
  }
  return {
    path: fileName,
    exists: false,
    source: 'path',
  };
}

function resolveBinary(options) {
  const bundled = resolveBundledBinary(options);
  if (bundled.exists) {
    return bundled;
  }
  const fromPath = resolvePathBinary(options.name, {
    platform: options.platform,
  });
  if (fromPath.exists) {
    return fromPath;
  }
  return bundled;
}

module.exports = {
  binaryName,
  resolveBundledBinary,
  resolvePathBinary,
  resolveBinary,
};
