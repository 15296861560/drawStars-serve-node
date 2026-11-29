/**
 * 皮肤图鉴：列表（解锁/进度/当前）与切换
 */
import { Injectable } from '@nestjs/common'
import { PetCoreService } from './pet.core.service'
import { PetException } from './pet.exception'
import { PET_CODES, PET_SKINS } from './pet.constants'
import { petView } from './pet.util'

@Injectable()
export class PetSkinService {
  constructor(private readonly core: PetCoreService) {}

  async list(auth: Record<string, unknown>) {
    const userId = this.core.uidOf(auth)
    const pet = await this.core.getPet(userId)
    const [rows, owned, stats] = await Promise.all([
      this.core.db.petSkin.findMany({ where: { status: 1 }, orderBy: { sort: 'asc' } }),
      this.core.db.petSkinUnlock.findMany({ where: { userId } }),
      this.core.skinStats(userId, pet),
    ])
    const source = rows.length
      ? rows.map(r => ({
          skinKey: r.skinKey,
          species: r.species,
          name: r.name,
          unlockType: r.unlockType,
          unlockValue: r.unlockValue,
          assetKey: r.assetKey,
          copywriting: r.copywriting,
        }))
      : PET_SKINS.map(s => ({ ...s, assetKey: '' }))
    const ownedSet = new Set(owned.map(o => o.skinKey))
    const applicable = (species: string) =>
      !pet || species === 'all' || species === pet.species
    return {
      skins: source.map(s => {
        const value = (stats as Record<string, number>)[s.unlockType] || 0
        const unlocked =
          s.unlockType === 'default' ? applicable(s.species) : ownedSet.has(s.skinKey)
        return {
          ...s,
          unlocked,
          current: Boolean(pet && pet.skinKey === s.skinKey),
          progress: {
            value: Math.min(value, s.unlockValue),
            target: s.unlockValue,
            percent: s.unlockValue > 0 ? Math.min(100, Math.round((value / s.unlockValue) * 100)) : 100,
          },
        }
      }),
      current: pet ? pet.skinKey : '',
      fragment: 0,
    }
  }

  async equip(auth: Record<string, unknown>, skinKey: string) {
    const userId = this.core.uidOf(auth)
    const pet = await this.core.requirePet(userId)
    const skin = await this.core.db.petSkin.findUnique({ where: { skinKey } })
    const meta = skin || PET_SKINS.find(s => s.skinKey === skinKey)
    if (!meta) throw new PetException(PET_CODES.INVALID_PARAM, '皮肤不存在')
    if (meta.species !== 'all' && meta.species !== pet.species) {
      throw new PetException(PET_CODES.INVALID_PARAM, '这款皮肤不适用于你的宠物')
    }
    if (meta.unlockType !== 'default') {
      const owned = await this.core.db.petSkinUnlock.findUnique({
        where: { userId_skinKey: { userId, skinKey } },
      })
      if (!owned) throw new PetException(PET_CODES.INVALID_PARAM, '还没有解锁这款皮肤')
    }
    const updated = await this.core.db.pet.update({
      where: { id: pet.id },
      data: { skinKey },
    })
    await this.core.addEvent(userId, 'skin_equip', `换上了${meta.name}`)
    return { pet: petView(updated), skinKey }
  }
}
