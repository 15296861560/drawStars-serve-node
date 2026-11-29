import { HttpException, HttpStatus } from '@nestjs/common'

/**
 * 宠物域业务异常：response 携带字符串 code，由 AllExceptionsFilter 透传
 */
export class PetException extends HttpException {
  constructor(code: string, msg: string, status: HttpStatus = HttpStatus.BAD_REQUEST) {
    super({ code, msg }, status)
  }
}
