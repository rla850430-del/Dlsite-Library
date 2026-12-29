// API 에러 타입. 모든 에러 응답은 { error: { code, message, details } } 형식을 따른다.

export class AppError extends Error {
  constructor(status, code, message, details = {}, headers = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = headers;
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, details: this.details } };
  }
}

export function validationError(message, details = {}) {
  return new AppError(400, 'VALIDATION_ERROR', message, details);
}

export function notFound(message = '대상을 찾을 수 없습니다.', details = {}) {
  return new AppError(404, 'NOT_FOUND', message, details);
}

export function pathOutsideRoot(message = '요청한 경로가 저장소 루트를 벗어났습니다.') {
  return new AppError(403, 'PATH_OUTSIDE_ROOT', message);
}

export function forbiddenRemote(message = '로컬(loopback) 요청에서만 허용되는 동작입니다.') {
  return new AppError(403, 'FORBIDDEN_REMOTE_ACTION', message);
}

export function conflict(message = '동일 유형의 작업이 이미 실행 중입니다.', details = {}) {
  return new AppError(409, 'CONFLICT', message, details);
}

export function rangeNotSatisfiable(sizeBytes, message = '요청한 Range 범위가 파일 크기를 벗어났습니다.') {
  return new AppError(416, 'RANGE_NOT_SATISFIABLE', message, { size_bytes: sizeBytes }, {
    'Content-Range': `bytes */${sizeBytes}`,
  });
}
