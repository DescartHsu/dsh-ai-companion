import { randomUUID } from 'node:crypto';
import { link, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

function busy(message) {
  return Object.assign(new Error(message), {code:'EEXIST'});
}

async function owner(path) {
  try { return (await readFile(path, 'utf8')).trim(); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

// Only one process may remove a given dead PID's marker. The OS releases
// this short-lived guard even if the recovering process itself is killed.
async function recover(path, pid) {
  const name = 'dsh-ai-companion-recover-' + pid;
  const address = process.platform === 'win32' ? {path:'\\\\.\\pipe\\' + name}
    : process.platform === 'linux' ? {path:'\0' + name}
    : {host:'127.0.0.1', port:49152 + pid % 16384, exclusive:true};
  const guard = createServer(socket => socket.destroy());
  try {
    await new Promise((resolve, reject) => {
      guard.once('error', reject);
      guard.listen(address, resolve);
    });
  } catch (error) { if (error.code === 'EADDRINUSE') return false; throw error; }
  try {
    if (await owner(path) === String(pid) && !isAlive(pid)) await unlink(path);
    return true;
  } finally { await new Promise(resolve => guard.close(resolve)); }
}

async function publish(temp, path) {
  try { await link(temp, path); return; }
  catch (error) {
    if (!['ENOTSUP','EOPNOTSUPP','EPERM','ENOSYS'].includes(error.code)) throw error;
  }
  // FAT and some shared volumes support exclusive creation but not hard links.
  const handle = await open(path, 'wx', 0o600);
  try { await handle.writeFile(String(process.pid)); }
  catch (error) { await unlink(path); throw error; }
  finally { await handle.close(); }
}

export async function acquireEngineLock(path) {
  // Publish the complete PID in one filesystem operation. Older releases
  // use the same marker and cannot start while this instance is running.
  const temp = path + '.' + randomUUID() + '.tmp';
  await writeFile(temp, String(process.pid), {flag:'wx', mode:0o600});
  try {
    const deadline = Date.now() + 1500;
    for (;;) {
      try { await publish(temp, path); break; }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      const value = await owner(path);
      if (value === null) continue;
      const pid = Number(value);
      const valid = /^[1-9]\d*$/.test(value) && Number.isSafeInteger(pid) && pid <= 2147483647;
      if (valid && !isAlive(pid)) {
        if (await recover(path, pid)) continue;
        if (Date.now() >= deadline) throw busy('AI伙伴正在恢复数据目录的启动锁，请稍后重新启用插件。');
      } else if (Date.now() >= deadline) {
        if (valid) throw busy('AI伙伴数据目录正在被进程 ' + pid + ' 使用。请先关闭使用此目录的另一实例，再重新启用插件。');
        throw busy('AI伙伴启动锁缺少有效进程号。请先完全退出使用此目录的 DSH 和独立实例，再将 ' + path + ' 改名备份并重启。');
      }
      // Allow a previous instance to finish disposing on a hot reload.
      await delay(75);
    }
  } finally { await unlink(temp); }
}
