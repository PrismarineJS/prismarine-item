// NbtPredicate uses CompoundTag.toString() as its persisted value. Keys are
// sorted, string values always quoted, and Java's numeric suffixes are part
// of the component hash.
const escapes = { '\b': 'b', '\t': 't', '\n': 'n', '\f': 'f', '\r': 'r' }

function quote (s) {
  const first = s.match(/['"]/)
  const delimiter = first?.[0] === '"' ? "'" : '"'
  let result = delimiter
  for (const c of s) {
    if (c === delimiter || c === '\\') result += '\\' + c
    else if (c.charCodeAt(0) < 32) result += '\\' + (escapes[c] ?? 'x' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
    else result += c
  }
  return result + delimiter
}

function floating (n, single) {
  if (Object.is(n, -0)) return '-0.0'
  if (!Number.isFinite(n)) return String(n)
  // Java chooses the shortest round-tripping decimal with at least two
  // significant digits, including for subnormals such as 4.9E-324.
  const maxDigits = single ? 9 : 17
  let decimal
  for (let digits = 2; digits <= maxDigits; digits++) {
    decimal = n.toExponential(digits - 1)
    const rounded = Number(decimal)
    if ((single ? Math.fround(rounded) : rounded) === n) break
  }
  const [mantissa, exp] = decimal.split('e')
  const exponent = Number(exp)
  if (exponent >= 7 || exponent < -3) return mantissa + 'E' + exponent
  const rounded = Number(decimal)
  return Number.isInteger(rounded) ? rounded + '.0' : String(rounded)
}

const long = v => Array.isArray(v) ? (BigInt(v[0]) << 32n) + BigInt(v[1] >>> 0) : BigInt(v)
function snbt ({ type, value }) {
  switch (type) {
    case 'compound': return '{' + Object.keys(value).sort().map(k => {
      const key = /^[a-z._][a-z0-9._+-]*$/i.test(k) && !/^(true|false)$/i.test(k) ? k : quote(k)
      return key + ':' + snbt(value[k])
    }).join(',') + '}'
    case 'list': return '[' + value.value.map(v => {
      const wrapped = value.type === 'compound' && Object.keys(v).length === 1 && Object.hasOwn(v, '')
      return snbt(wrapped ? v[''] : { type: value.type, value: v })
    }).join(',') + ']'
    case 'string': return quote(value)
    case 'byte': return value + 'b'
    case 'short': return value + 's'
    case 'int': return String(value)
    case 'long': return long(value) + 'L'
    case 'float': return floating(value, true) + 'f'
    case 'double': return floating(value, false) + 'd'
    case 'byteArray': return '[B;' + Array.from(value, n => (n << 24 >> 24) + 'B').join(',') + ']'
    case 'intArray': return '[I;' + Array.from(value).join(',') + ']'
    case 'longArray': return '[L;' + Array.from(value, n => long(n) + 'L').join(',') + ']'
    default: throw new TypeError('Unexpected SNBT type ' + type)
  }
}

module.exports = snbt
