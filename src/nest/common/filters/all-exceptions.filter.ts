import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus
} from '@nestjs/common'

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp()
    const response = ctx.getResponse()

    if (exception instanceof HttpException) {
      const status = exception.getStatus()
      const payload = exception.getResponse()
      const payloadObj = typeof payload === 'object' && payload ? (payload as Record<string, unknown>) : null
      const message =
        typeof payload === 'string'
          ? payload
          : (payloadObj?.msg as string) || (payloadObj?.message as string) || exception.message
      // 业务异常（如 PetException）自带字符串 code，透传给客户端
      const businessCode =
        payloadObj && typeof payloadObj.code === 'string' ? payloadObj.code : ''

      response.status(status).json({
        status: false,
        msg: message || '请求失败',
        code:
          businessCode ||
          (status === HttpStatus.UNAUTHORIZED ? 'TOKEN-FAIL' : 'REQUEST-ERROR'),
        data: null
      })
      return
    }

    const message =
      exception instanceof Error ? exception.message : '服务器内部错误'
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      status: false,
      msg: message,
      code: 'INTERNAL_ERROR',
      data: null
    })
  }
}
