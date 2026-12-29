// 서버 PC(Windows) 화면에 기본 폴더 선택 창(Shell.Application.BrowseForFolder)을 띄우고 선택한 경로를 반환한다.
// 서버 프로세스가 사용자 데스크톱 세션에서 실행 중이어야 창이 보인다(세션 없는 서비스 등에서는 오류).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AppError } from '../errors.js';

const SCRIPT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'pick-folder.ps1');

function powershellExe() {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(candidate) ? candidate : 'powershell.exe';
}

// 반환: Promise<{ selected: boolean, path: string|null }>
export function pickFolderOnServer({ title = '스캔할 폴더 선택', timeoutMs = 600000, scriptPath = SCRIPT_PATH } = {}) {
  if (process.platform !== 'win32') {
    return Promise.reject(new AppError(400, 'PICKER_UNSUPPORTED', '폴더 선택 창은 Windows 에서만 사용할 수 있습니다.'));
  }
  return new Promise((resolve, reject) => {
    let child;
    try {
      // 주의: windowsHide:true 로 띄우면 STARTUPINFO 가 SW_HIDE 라서 폴더 선택 창 자체가 보이지 않는다.
      // 콘솔 창은 -WindowStyle Hidden 으로 숨기고, 폴더 선택 창은 화면에 표시되도록 windowsHide:false 로 실행한다.
      child = spawn(
        powershellExe(),
        ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath, '-Title', title],
        { windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (err) {
      reject(new AppError(500, 'PICKER_FAILED', `폴더 선택 창을 열지 못했습니다: ${err?.message || err}`));
      return;
    }
    const out = [];
    const errOut = [];
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish(reject, new AppError(504, 'PICKER_TIMEOUT', '폴더 선택 창 응답 시간이 초과되었습니다.'));
    }, timeoutMs);
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => errOut.push(c));
    child.on('error', (err) => {
      finish(reject, new AppError(500, 'PICKER_FAILED', `폴더 선택 창을 실행하지 못했습니다: ${err?.message || err}`));
    });
    child.on('close', (code) => {
      const stdout = Buffer.concat(out).toString('utf8').trim();
      const stderr = Buffer.concat(errOut).toString('utf8').trim();
      if (code !== 0 && !stdout) {
        finish(
          reject,
          new AppError(500, 'PICKER_FAILED', `폴더 선택 창 실행 실패${stderr ? `: ${stderr.slice(0, 200)}` : ` (exit ${code})`}`),
        );
        return;
      }
      let parsed = null;
      try {
        const lines = stdout.split(/\r?\n/).filter((l) => l.trim() !== '');
        parsed = JSON.parse(lines[lines.length - 1] || 'null');
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== 'object') {
        finish(reject, new AppError(500, 'PICKER_FAILED', '폴더 선택 결과를 해석하지 못했습니다.'));
        return;
      }
      if (!parsed.selected) {
        finish(resolve, { selected: false, path: null });
        return;
      }
      const p = typeof parsed.path === 'string' ? parsed.path.trim() : '';
      if (!p || !path.isAbsolute(p)) {
        finish(reject, new AppError(500, 'PICKER_FAILED', '선택한 폴더 경로가 올바르지 않습니다.'));
        return;
      }
      finish(resolve, { selected: true, path: path.resolve(p) });
    });
  });
}
