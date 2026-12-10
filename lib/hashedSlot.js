// Component hashes are taken over the codec form (the shape a data pack
// writes), while the wire carries the network form. lib/hashedSlot.json holds
// each component's codec shape; what remains here turns the network form into
// the codec form where the two differ, mostly registry ids into names.
const { createProtoDef, hashValue } = require('./hashOps')
const shapes = require('./hashedSlot.json')
const { createComponentCodecs } = require('./componentCodecs')
const { isDeepStrictEqual } = require('node:util')

const proto = createProtoDef()
proto.addTypes(shapes.types)
proto.addTypes(shapes.components)

const DYE_COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']
const ATTRIBUTE_OPERATIONS = { add: 'add_value', multiply_base: 'add_multiplied_base', multiply_total: 'add_multiplied_total' }
const EQUIPMENT_SLOT_GROUPS = { main_hand: 'mainhand', off_hand: 'offhand' }
// Components with no codec never hash, on any version.
const NOT_HASHED = new Set(['creative_slot_lock', 'map_post_processing', 'additional_trade_cost'])

function loader (registry) {
  const key = name => name.includes(':') ? name : `minecraft:${name}`
  const componentTypeNames = registry.protocol.types.SlotComponentType[1].mappings
  const modern = registry.version.version >= 778
  const components = modern ? { ...shapes.components, ...shapes.components26 } : shapes.components
  const codecs = modern ? createComponentCodecs(registry, (value, type) => hashValue(proto, value, type), hashComponent) : {}

  // A converter returns undefined when the value can't be put in codec form,
  // which makes the whole component unhashable.
  const all = values => values.includes(undefined) ? undefined : values
  const dyeColor = value => typeof value === 'number' ? DYE_COLORS[value] : value
  const filterable = page => ({ raw: page.content, filtered: page.filteredContent })
  // A data pack can add enchantments, which the static registry lacks
  const enchantments = data => {
    const names = data.enchantments.map(e => registry.enchantments[e.id]?.name)
    if (names.includes(undefined)) return undefined
    return Object.fromEntries(names.map((name, i) => [key(name), data.enchantments[i].level]))
  }

  function uuid (str) {
    const hex = str.replace(/-/g, '')
    return [0, 8, 16, 24].map(i => parseInt(hex.slice(i, i + 8), 16) | 0)
  }

  function itemStack (slot) {
    if (!slot || slot.itemCount === 0) return undefined
    if (modern) {
      const components = {}
      for (const component of slot.components) {
        const hash = hashComponent(component.type, component.data)
        if (hash === undefined) return undefined
        components[key(component.type)] = hash
      }
      for (const component of slot.removeComponents) {
        components['!' + key(component.type)] = hashValue(proto, {}, ['map', {}])
      }
      return { id: key(registry.items[slot.itemId].name), count: slot.itemCount, components }
    }
    if (slot.components.length || slot.removeComponents.length) return undefined
    return { id: key(registry.items[slot.itemId].name), count: slot.itemCount }
  }

  function attributeModifier (m) {
    const attribute = registry.attributesArray[m.typeId]
    if (!attribute) return undefined
    return {
      type: key(attribute.resource),
      id: key(m.name),
      amount: m.value,
      operation: ATTRIBUTE_OPERATIONS[m.operation],
      slot: EQUIPMENT_SLOT_GROUPS[m.slot] ?? m.slot,
      display: m.display && { type: m.display.type, value: m.display.type === 'override' ? m.display.component : undefined }
    }
  }

  const converters = {
    entity_data: data => {
      if (data.data === undefined) return data // 1.21.5-1.21.9 send the id inside the tag
      const entity = registry.entitiesArray[data.type]
      if (!entity) return undefined
      return { type: 'compound', value: { id: { type: 'string', value: key(entity.name) }, ...data.data.value } }
    },
    block_entity_data: data => data.data === undefined ? data : undefined, // 1.21.9+ send a block entity type id, which the registry lacks
    enchantments,
    stored_enchantments: enchantments,
    base_color: dyeColor,
    'wolf/collar': dyeColor,
    'cat/collar': dyeColor,
    'sheep/color': dyeColor,
    'shulker/color': dyeColor,
    'tropical_fish/base_color': dyeColor,
    'tropical_fish/pattern_color': dyeColor,
    block_state: data => Object.fromEntries(data.properties.map(p => [p.name, p.value])),
    food: data => ({ nutrition: data.nutrition, saturation: data.saturationModifier, can_always_eat: data.canAlwaysEat }),
    tooltip_display: data => ({ hide_tooltip: data.hideTooltip, hidden_components: data.hiddenComponents.map(id => key(componentTypeNames[id])) }),
    writable_book_content: data => ({ pages: data.pages.map(filterable) }),
    written_book_content: data => ({
      ...data,
      title: { raw: data.rawTitle, filtered: data.filteredTitle },
      pages: data.pages.map(page => filterable(page))
    }),
    charged_projectiles: data => all(data.projectiles.map(itemStack)),
    bundle_contents: data => all(data.contents.map(itemStack)),
    container: data => all(data.contents
      .map((slot, i) => !slot || slot.itemCount === 0 ? null : { slot: i, item: itemStack(slot) })
      .filter(Boolean)
      .map(entry => entry.item === undefined ? undefined : entry)),
    profile: data => data.type !== undefined
      ? undefined // resolvable profiles (1.21.9, 26.1+)
      : { name: data.name, id: data.uuid == null ? undefined : uuid(data.uuid), properties: data.properties },
    attribute_modifiers: data => all((data.attributes ?? data).map(attributeModifier)) // wrapped in a container from 1.21.11
  }

  function registryName (registryId, id) {
    const entries = registry.serverRegistryEntries?.[registryId] ?? registry.loginPacket.dimensionCodec[registryId]?.entries
    return entries?.[id]?.key
  }

  const provider = (wire, type) => wire.constant ? { type, value: wire.value } : { type: 'string', value: key(wire.value) }
  const signText = wire => ({
    messages: wire.messages,
    filtered_messages: isDeepStrictEqual(wire.messages, wire.filteredMessages) ? undefined : wire.filteredMessages,
    color: dyeColor(wire.color),
    has_glowing_text: wire.hasGlowingText
  })

  if (modern) {
    Object.assign(converters, {
      block_transformer: id => registryName('minecraft:block_transformer', id),
      provides_pottery_pattern: id => registryName('minecraft:decorated_pot_pattern', id),
      villager_food: data => ({ nutrition: data.value }),
      'cushion/color': dyeColor,
      compostable: data => ({ layers: provider(data.layers, 'int') }),
      cooking_fuel: data => ({ burn_time: provider(data.burnTime, 'int'), speed_multiplier: provider(data.speedMultiplier, 'float') }),
      brewing_fuel: data => ({ uses: provider(data.uses, 'int'), speed_multiplier: provider(data.speedMultiplier, 'float') }),
      mob_visibility: ({ entities, multiplier }) => {
        const ids = entities.ids?.map(id => key(registry.entities[id].name))
        const targeting = entities.name != null ? '#' + key(entities.name) : ids.length === 1 ? ids[0] : ids
        return {
          targeting_entity_types: typeof targeting === 'string'
            ? { type: 'string', value: targeting }
            : { type: 'list', value: { type: 'string', value: targeting } },
          visibility: multiplier
        }
      },
      pot_decorations: sides => {
        const result = {}
        for (const [side, slot] of Object.entries(sides)) {
          if (!slot) continue
          result[side] = itemStack(slot)
          if (!result[side]) return undefined
        }
        return result
      },
      sulfur_cube_content: itemStack,
      use_remainder: itemStack,
      sign_text_back: signText,
      sign_text_front: signText
    })
  }

  // Returns the hash as a signed 32-bit int (the wire type), or undefined
  // when the component's value can't be reproduced in codec form.
  function hashComponent (type, data) {
    if (Object.hasOwn(codecs, type)) return codecs[type](data)
    if (!(type in components)) return undefined
    const convert = converters[type]
    const codec = convert ? convert(data) : data
    if (convert && codec === undefined) return undefined
    return hashValue(proto, codec, components[type])
  }

  return { hashComponent, hashedTypes: [...new Set([...Object.keys(components), ...Object.keys(codecs)])], NOT_HASHED }
}

module.exports = loader
loader.proto = proto
loader.hash = (value, type) => hashValue(proto, value, type)
