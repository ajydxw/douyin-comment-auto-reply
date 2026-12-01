const {spawn, execFileSync} = require('node:child_process');

function createBatchProcess(file, timeout = 420000) {
  let current, busy = false;
  const kill = child => { if (child?.pid) try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {windowsHide:true, stdio:'ignore'}); } catch {} };
  return {
    async run(mode) {
      if (busy) throw Error('A reply batch is already running.');
      busy = true;
      try {
        if (!current) {
          current = spawn(process.execPath, [file, '--serve'], {windowsHide:true, stdio:['ignore','inherit','inherit','ipc']});
          const launched = current;
          launched.once('exit', () => { if (current === launched) current = null; });
        }
        const child = current;
        return await new Promise((resolve, reject) => {
          const finish = (error, code) => {
            clearTimeout(timer); child.off('message', message); child.off('exit', exited); child.off('error', failed);
            error ? reject(error) : resolve(code);
          };
          const message = result => result.error ? finish(Error(result.error)) : finish(null, result.code);
          const exited = code => finish(Error(`Reply worker exited ${code}`));
          const failed = error => { if (current === child) current = null; finish(error); };
          const timer = setTimeout(() => {
            if (current === child) current = null;
            kill(child);
            finish(Object.assign(Error('全部作品批次超时；保留不明提交。'), {code:'BATCH_TIMEOUT'}));
          }, timeout);
          child.on('message', message); child.once('exit', exited); child.once('error', failed);
          child.send({mode}, error => { if (error) failed(error); });
        });
      } finally { busy = false; }
    },
    async close() {
      const child = current; current = null;
      if (!child || child.exitCode !== null) return;
      await new Promise(resolve => {
        const timer = setTimeout(() => { kill(child); resolve(); }, 10000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
        if (child.connected) child.send({mode:'close'}, error => { if (error) kill(child); });
        else kill(child);
      });
    },
  };
}
module.exports = {createBatchProcess};
