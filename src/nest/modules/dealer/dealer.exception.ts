import { HttpException, HttpStatus } from '@nestjs/common'

/**
 * 发牌助手业务异常：响应携带字符串 code，由 AllExceptionsFilter 透传
 * 前端 request 封装拿到 err.code / err.message
 */
export class DealerException extends HttpException {
  constructor(code: string, msg: string, status: HttpStatus = HttpStatus.BAD_REQUEST) {
    super({ code, msg }, status)
  }
}
