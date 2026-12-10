const { isDeepStrictEqual } = require('node:util')
const variants = require('./entityVariantIds.json')
const snbt = require('./snbt')
const shapes = require('./hashedSlot.json')

function createComponentCodecs (registry, hash, hashComponent) {
  const str = value => hash(value, 'string')
  const int = value => hash(value, 'int')
  const byte = value => hash(value, 'byte')
  const float = value => hash(value, 'float')
  const bool = value => hash(value, 'boolean')
  const nbt = value => hash(value, 'nbt')
  const text = value => hash(value, 'text')
  const name = value => value.includes(':') ? value : 'minecraft:' + value
  const resource = value => str(name(value))
  const persisted = new WeakMap([[bool, tag => bool(tag.value !== 0)], [text, text]])
  const readTag = (encode, tag) => (persisted.get(encode) ?? nbt)(tag)
  function withTag (encode, fromTag) {
    persisted.set(encode, fromTag)
    return encode
  }
  function tagList (tag, encode) {
    return hash(tag.value.value.map(value => encode({ type: tag.value.type, value })), ['list', 'component_hash'])
  }
  const list = encode => withTag(values => hash(values.map(v => encode(v)), ['list', 'component_hash']), tag => tagList(tag, t => readTag(encode, t)))
  const compactList = encode => {
    const many = list(encode)
    return withTag(values => values.length === 1 ? encode(values[0]) : many(values),
      tag => readTag(tag.type === 'list' ? many : encode, tag))
  }
  const map = entries => hash(Object.fromEntries(entries), ['dict', 'component_hash'])
  const omitted = Symbol('absent optional field')
  const optional = (encode, fallback) => withTag(value => value == null || isDeepStrictEqual(value, fallback) ? omitted : encode(value), tag => readTag(encode, tag))

  // RecordCodecBuilder fields use the persisted name on the left. A pair
  // selects a different network field when a camel-case conversion is insufficient.
  function record (fields) {
    const entries = Object.entries(fields).map(([key, spec]) => {
      const [wire, encode] = Array.isArray(spec) ? spec : [key.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), spec]
      return [key, wire, encode]
    })
    const readers = Object.fromEntries(entries.map(([key, , encode]) => [key, encode]))
    return withTag(value => map(entries.map(([key, wire, encode]) => [key, encode(value[wire] ?? value[key])])
      .filter(([, field]) => field !== omitted)), tag => map(Object.entries(tag.value).map(([key, t]) => [key, readTag(readers[key], t)])))
  }

  const missingReference = Symbol('unresolved registry reference')
  const staticNames = new Map()
  function registryKey (type, id) {
    const key = name(type)
    const entries = registry.serverRegistryEntries?.[key] ?? registry.loginPacket.dimensionCodec?.[key]?.entries
    if (entries) {
      if (!entries[id]) throw missingReference
      return entries[id].key
    }
    if (!staticNames.has(key)) {
      const names = []
      for (const [name, entry] of Object.entries(registry.registries[key]?.entries ?? {})) names[entry.protocol_id] = name
      staticNames.set(key, names)
    }
    const result = staticNames.get(key)[id]
    if (result === undefined) throw missingReference
    return result
  }

  const ref = type => id => str(registryKey(type, id))
  const holder = (type, idField, inline) => withTag(
    value => value.data == null ? ref(type)(value[idField]) : inline(value.data),
    tag => tag.type === 'compound' ? readTag(inline, tag) : nbt(tag)
  )
  const holderSet = type => value => value.name == null
    ? compactList(ref(type))(value.ids ?? value.blockIds)
    : str('#' + name(value.name))
  const sound = holder('sound_event', 'soundId', record({ sound_id: ['soundName', resource], range: ['fixedRange', optional(float)] }))
  const effectDetails = record({
    amplifier: optional(byte, 0),
    duration: optional(int, 0),
    ambient: optional(bool, false),
    show_particles: optional(bool, true),
    show_icon: bool,
    hidden_effect: optional(value => effectDetails(value))
  })
  function effect ({ id, details }) {
    // The details MapCodec is inlined alongside the registry id.
    return effectRecord({ id, ...details })
  }
  const effectRecord = record({
    id: ref('mob_effect'),
    amplifier: optional(byte, 0),
    duration: optional(int, 0),
    ambient: optional(bool, false),
    show_particles: optional(bool, true),
    show_icon: bool,
    hidden_effect: optional(value => effectDetails(value))
  })
  persisted.set(effect, tag => readTag(effectRecord, tag))
  const consumeEffects = {
    apply_effects: record({ type: resource, effects: list(effect), probability: optional(float, 1) }),
    remove_effects: record({ type: resource, effects: holderSet('mob_effect') }),
    clear_all_effects: record({ type: resource }),
    teleport_randomly: record({ type: resource, diameter: optional(float, 16), directional_particles: optional(bool, true) }),
    play_sound: record({ type: resource, sound })
  }
  const consumeEffectList = list(withTag(effect => consumeEffects[effect.type](effect),
    tag => readTag(consumeEffects[tag.value.type.value.replace(/^minecraft:/, '')], tag)))
  const damageTypeSet = holderSet('damage_type')
  const damageReduction = record({ horizontal_blocking_angle: optional(float, 90), type: optional(damageTypeSet), base: float, factor: float })
  const condition = optional(record({ max_duration_ticks: int, min_speed: optional(float, 0), min_relative_speed: optional(float, 0) }))
  const trimMaterial = holder('trim_material', 'materialId', record({ palette_id: ['assetBase', resource], description: text }))
  const trimPattern = holder('trim_pattern', 'patternId', record({ asset_id: resource, description: text, decal: bool }))
  const firework = record({
    shape: str,
    colors: optional(list(int), []),
    fade_colors: optional(list(int), []),
    has_trail: optional(bool, false),
    has_twinkle: optional(bool, false)
  })
  const dyeColors = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']
  const pattern = holder('banner_pattern', 'patternId', record({ asset_id: resource, translation_key: str }))
  const typedEntity = (type, id, tag) => nbt({
    type: 'compound',
    value: { ...tag.value, id: { type: 'string', value: registryKey(type, id) } }
  })
  const propertyMatcher = p => p.isExactMatch
    ? str(p.value.exactValue)
    : record({ min: ['minValue', optional(str)], max: ['maxValue', optional(str)] })(p.value)
  function exactComponents (entries) {
    return map(entries.map(c => {
      const value = hashComponent(c.type, c.data)
      if (value === undefined) throw missingReference
      return [name(c.type), value]
    }))
  }
  // Exact matchers nested inside a collection predicate arrive already encoded
  // with NbtOps. Replay their persisted shape to recover boolean and text types.
  function shapeTag (tag, shape) {
    if (shape === 'text') return text(tag)
    if (shape === 'boolean') return bool(tag.value !== 0)
    if (typeof shape === 'string' && shapes.types[shape]) return shapeTag(tag, shapes.types[shape])
    if (!Array.isArray(shape)) return nbt(tag)
    const [kind, fields] = shape
    if (kind === 'list' && tag.type === 'list') return tagList(tag, t => shapeTag(t, fields))
    if (tag.type !== 'compound') return nbt(tag)
    return map(Object.entries(tag.value).map(([key, child]) => {
      const field = kind === 'dict' ? fields : fields[key]
      return [key, shapeTag(child, field?.type ?? field)]
    }))
  }
  function persistedComponent (type, tag) {
    const encode = codecs[type]
    if (persisted.has(encode)) return readTag(encode, tag)
    return shapeTag(tag, shapes.components26[type] ?? shapes.components[type])
  }
  function predicatePayload (tag, predicate, key) {
    const fireworkFlag = (predicate === 'firework_explosion' || predicate === 'fireworks') && (key === 'has_trail' || key === 'has_twinkle')
    const bookFlag = predicate === 'written_book_content' && key === 'resolved'
    if (tag.type === 'byte' && (fireworkFlag || bookFlag)) return bool(tag.value !== 0)
    if (tag.type === 'compound') {
      return map(Object.entries(tag.value).map(([k, v]) => {
        if (key === 'components') return [k, persistedComponent(k.replace(/^minecraft:/, ''), v)]
        const nested = key === 'predicates' ? k.replace(/^minecraft:/, '') : predicate
        return [k, predicatePayload(v, nested, k)]
      }))
    }
    if (tag.type === 'list') {
      return list(v => predicatePayload({ type: tag.value.type, value: v }, predicate, key))(tag.value.value)
    }
    return nbt(tag)
  }
  const blockPredicate = record({
    blocks: ['blockSet', optional(holderSet('block'))],
    state: ['properties', optional(properties => map(properties.map(p => [p.name, propertyMatcher(p)])))],
    nbt: optional(tag => str(snbt(tag))),
    components: ['components', m => optional(exactComponents, [])(m.exactMatchers)],
    predicates: ['components', m => optional(matches => map(matches.map(p => [name(p.type), predicatePayload(p.data, p.type)])), [])(m.partialMatchers)]
  })

  const codecs = {
    break_sound: sound,
    use_effects: record({ can_sprint: optional(bool, false), interact_vibrations: optional(bool, true), speed_multiplier: optional(float, Math.fround(0.2)) }),
    damage_type: ref('damage_type'),
    damage_resistant: data => record({ types: damageTypeSet })({ types: data }),
    repairable: record({ items: holderSet('item') }),
    dye: str,
    enchantable: value => record({ value: int })({ value }),
    use_cooldown: record({ seconds: float, cooldown_group: optional(resource) }),
    consumable: record({
      consume_seconds: optional(float, Math.fround(1.6)),
      animation: optional(str, 'eat'),
      sound: optional(sound),
      has_consume_particles: ['makes_particles', optional(bool, true)],
      on_consume_effects: ['effects', optional(consumeEffectList, [])]
    }),
    death_protection: record({ death_effects: ['effects', optional(consumeEffectList, [])] }),
    blocks_attacks: record({
      block_delay_seconds: optional(float, 0),
      disable_cooldown_scale: optional(float, 1),
      damage_reductions: optional(list(damageReduction), [{ horizontalBlockingAngle: 90, type: undefined, base: 0, factor: 1 }]),
      item_damage: optional(record({ threshold: float, base: float, factor: float }), { threshold: 1, base: 0, factor: 1 }),
      bypassed_by: optional(damageTypeSet),
      block_sound: optional(sound),
      disabled_sound: ['disableSound', optional(sound)]
    }),
    tool: record({
      rules: list(record({ blocks: holderSet('block'), speed: optional(float), correct_for_drops: ['correctDropForBlocks', optional(bool)] })),
      default_mining_speed: optional(float, 1),
      damage_per_block: optional(int, 1),
      can_destroy_blocks_in_creative: optional(bool, true)
    }),
    weapon: record({ item_damage_per_attack: optional(int, 1), disable_blocking_for_seconds: optional(float, 0) }),
    piercing_weapon: record({ deals_knockback: optional(bool, true), dismounts: optional(bool, false), sound: optional(sound), hit_sound: optional(sound) }),
    kinetic_weapon: record({
      contact_cooldown_ticks: optional(int, 10),
      delay_ticks: optional(int, 0),
      dismount_conditions: condition,
      knockback_conditions: condition,
      damage_conditions: condition,
      forward_movement: optional(float, 0),
      damage_multiplier: optional(float, 1),
      sound: optional(sound),
      hit_sound: optional(sound)
    }),
    attack_range: record({
      min_reach: ['minRange', optional(float, 0)],
      max_reach: ['maxRange', optional(float, 3)],
      min_creative_reach: ['minCreativeRange', optional(float, 0)],
      max_creative_reach: ['maxCreativeRange', optional(float, 5)],
      hitbox_margin: optional(float, Math.fround(0.3)),
      mob_factor: optional(float, 1)
    }),
    equippable: record({
      slot: slot => str(slot.replace('_', '')),
      equip_sound: ['sound', optional(sound)],
      asset_id: ['model', optional(resource)],
      camera_overlay: optional(resource),
      allowed_entities: optional(holderSet('entity_type')),
      dispensable: optional(bool, true),
      swappable: optional(bool, true),
      damage_on_hurt: ['damageable', optional(bool, true)],
      equip_on_interact: optional(bool, false),
      can_be_sheared: ['shearable', optional(bool, false)],
      shearing_sound: optional(sound)
    }),
    potion_contents: record({
      potion: ['potionId', optional(ref('potion'))], custom_color: optional(int), custom_effects: optional(list(effect), []), custom_name: optional(str)
    }),
    suspicious_stew_effects: data => list(record({ id: ['effect', ref('mob_effect')], duration: optional(int, 160) }))(data.effects),
    fireworks: record({ flight_duration: optional(byte, 0), explosions: optional(list(firework), []) }),
    firework_explosion: firework,
    trim: record({ material: trimMaterial, pattern: trimPattern }),
    provides_trim_material: trimMaterial,
    jukebox_playable: holder('jukebox_song', 'songId', record({ sound_event: sound, description: text, length_in_seconds: float, comparator_output: int })),
    instrument: holder('instrument', 'instrumentId', record({ sound_event: sound, use_duration: float, range: float, description: text, durability_damage: optional(int, 0) })),
    provides_banner_patterns: holderSet('banner_pattern'),
    banner_patterns: data => list(record({ pattern, color: ['colorId', id => str(dyeColors[id])] }))(data.layers),
    can_place_on: data => compactList(blockPredicate)(data.predicates),
    can_break: data => compactList(blockPredicate)(data.predicates),
    lodestone_tracker: record({
      target: ['globalPosition', optional(record({ dimension: ['dimensionName', resource], pos: ['location', p => hash([p.x, p.y, p.z], 'int_array')] }))],
      tracked: optional(bool, true)
    }),
    bees: data => list(bee => record({ entity_data: () => typedEntity('entity_type', bee.entityType, bee.nbtData), ticks_in_hive: int, min_ticks_in_hive: int })(bee))(data.bees),
    block_entity_data: data => typedEntity('block_entity_type', data.type, data.data),
    enchantments: data => map(data.enchantments.map(e => [registryKey('enchantment', e.id), int(e.level)])),
    profile: data => record({
      id: ['uuid', optional(id => hash(id.replaceAll('-', '').match(/.{8}/g).map(n => parseInt(n, 16) | 0), 'int_array'))],
      name: optional(str),
      properties: optional(list(record({ name: str, value: str, signature: optional(str) })), []),
      texture: ['body', optional(resource)],
      cape: optional(resource),
      elytra: optional(resource),
      model: optional(str)
    })({ ...data, ...data.skinPatch }),
    'painting/variant': holder('painting_variant', 'variantId', record({ width: int, height: int, asset_id: resource, title: optional(text), author: optional(text) })),
    'villager/variant': ref('villager_type'),
    tooltip_display: record({
      hide_tooltip: optional(bool, false), split_lines: optional(bool, true), hidden_components: optional(list(ref('data_component_type')), [])
    })
  }
  codecs.stored_enchantments = codecs.enchantments
  for (const [component, names] of Object.entries(variants)) codecs[component] = id => str(names[id])
  for (const type of Object.values(registry.protocol.types.SlotComponentType[1].mappings)) {
    if (type.endsWith('/variant') || type.endsWith('/sound_variant')) codecs[type] ??= ref(type.replace('/', '_'))
  }
  return Object.fromEntries(Object.entries(codecs).map(([key, encode]) => [key, value => {
    try {
      return encode(value)
    } catch (e) {
      if (e === missingReference) return undefined
      throw e
    }
  }]))
}

module.exports = { createComponentCodecs }
