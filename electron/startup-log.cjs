const fs = require('node:fs');
const path = require('node:path');

function writeStartupLog(logFile, source, stream, value) {
  if (!logFile) return;
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const message = Buffer.isBuffer(value) ? value.toString() : String(value);
  fs.appendFileSync(logFile, `${new Date().toISOString()} [${source}:${stream}] ${message.trimEnd()}\n`);
}

module.exports = { writeStartupLog };
