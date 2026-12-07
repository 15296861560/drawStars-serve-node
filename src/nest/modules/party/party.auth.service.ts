/**
 * 登录注册（个人主体 · openid 口径，PRD 7.1 /api/party/auth）：
 * - 小程序 wx.login 静默 code → AppSecret（app_info.wechat_mp，永不下发前端）
 *   走 sns/jscode2session 换 openid，openid 与 oauth_info/user 平台账号一一对应
 * - 首次登录自动注册（昵称「星河旅人」），后续 party 业务走 tk_<uid> clientKey
 * - 业务失败一律抛非 2xx：客户端自动降级本机游客态，不影响其余接口在线探测
 * - 手机号相关：个人主体无法开通微信手机号快速验证组件，本链路不再涉及
 */
import { BadRequestException, HttpException, Injectable } from '@nestjs/common'
import { createAuthSession } from '../../../lib/refresh-token-service'
import wechatProvider from '../../../public/provider/oauth/wechatProvider'
import userService from '../../../public/service/userService'
import { PartyProfileService } from './party.profile.service'

/** 上游/凭证类故障统一以 502 透出 msg（客户端 catch 后降级本机游客态） */
function upstreamFail(e: unknown): HttpException {
  const msg = e instanceof Error ? e.message : String(e)
  return new HttpException(msg || '登录服务不可用', 502)
}

/** oauth_info 行 userId 归一化（serializeBigInt 后 userId/user_id 均可能存在） */
function oauthUserId(oauth: unknown): number {
  const row = (oauth as { userId?: unknown; user_id?: unknown }) || {}
  return Number(row.userId ?? row.user_id ?? 0)
}

@Injectable()
export class PartyAuthService {
  constructor(private readonly profileService: PartyProfileService) {}

  /** deviceKey：客户端 x-ds-device-key 解出的 dk_<key> 设备键（游客期数据挂载键），缺省为空串 */
  async login(body: { code?: unknown; channel?: unknown }, deviceKey: string) {
    const code = String((body && body.code) || '').trim()
    if (!code) throw new BadRequestException('缺少 wx.login code')

    // channel 白名单：mp=小程序（默认，兼容存量调用方），mg=小游戏（闲桌派对独立凭证 wechat_mg）
    const rawChannel = String((body && body.channel) || '').trim()
    const channel: 'mp' | 'mg' = rawChannel === 'mg' ? 'mg' : 'mp'

    // code 换 openid（复用 wechatProvider，按 channel 路由到对应 AppSecret）
    let openid = ''
    try {
      const session = await wechatProvider.codeToSession(code, channel)
      openid = session.openid
    } catch (e) {
      throw upstreamFail(e)
    }

    // 平台账号 upsert：oauth_info 有则登录，无则注册（与 loginApi/loginByWechat 同口径）
    let uid = oauthUserId(await userService.queryByOauth(openid))
    if (!uid) {
      const now = Date.now()
      const registered = await userService
        .registerByOauth(
          {
            name: '星河旅人',
            createTime: now,
            updateTime: now,
            level: 1,
            status: 'active',
            smsLoginEnabled: true,
            oauthLoginEnabled: true
          },
          'wechat',
          openid
        )
        .catch(() => false)
      if (typeof registered === 'object' && registered.userId) {
        uid = Number(registered.userId)
      }
      if (!uid) {
        // 并发注册竞争兜底（registerByOauth 对「用户已注册」返回 false）
        uid = oauthUserId(await userService.queryByOauth(openid))
      }
      if (!uid) throw upstreamFail('注册失败')
    }

    // 签发平台凭证对；accessToken 保持 AES 格式，refreshToken 独立旋转
    const { token, refreshToken } = await createAuthSession(uid).catch(e => {
      throw upstreamFail(e)
    })

    // 派生 party 档案：clientKey 与 AuthGuard 解析口径一致（party.util authUidKey）
    const profile = await this.profileService.ensureProfile('tk_' + uid)

    // 游客期数据并入正式身份（dk_<key> 名下星光/任务/对局/星愿 → tk_<uid>）；
    // 迁移失败不阻断登录：数据留在 dk 下，下次登录再并
    if (deviceKey) {
      try {
        await this.profileService.absorbDeviceIdentity(deviceKey, 'tk_' + uid)
      } catch (e) {
        console.warn('[party] absorbDeviceIdentity skipped:', e)
      }
    }

    return {
      token,
      refreshToken,
      user: {
        id: String(uid),
        name: profile.name,
        avatarUrl: profile.avatarUrl || ''
      }
    }
  }
}
