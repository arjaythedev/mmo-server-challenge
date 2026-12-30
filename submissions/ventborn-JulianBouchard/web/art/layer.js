import { clamp } from '../math.js'

export class Layer {
  constructor(width, height) {
    this.width = width
    this.height = height
    this.lastOwner = 0
    this.owners = new Uint16Array(width * height)
    this.materials = new Uint8Array(width * height)
    this.heights = new Float32Array(width * height)
  }

  newOwner() {
    this.lastOwner++
    return this.lastOwner
  }

  capsule(owner, material, from, to, lift = 0) {
    const [fromX, fromY, fromRadius] = from
    const [toX, toY, toRadius] = to
    const margin = Math.max(fromRadius, toRadius) + 1
    const left = Math.max(0, Math.floor(Math.min(fromX, toX) - margin))
    const right = Math.min(this.width - 1, Math.ceil(Math.max(fromX, toX) + margin))
    const top = Math.max(0, Math.floor(Math.min(fromY, toY) - margin))
    const bottom = Math.min(this.height - 1, Math.ceil(Math.max(fromY, toY) + margin))
    const alongX = toX - fromX
    const alongY = toY - fromY
    const lengthSquared = alongX * alongX + alongY * alongY || 1
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const along = clamp(((x - fromX) * alongX + (y - fromY) * alongY) / lengthSquared)
        const radius = fromRadius + (toRadius - fromRadius) * along
        const distance = Math.hypot(x - fromX - alongX * along, y - fromY - alongY * along)
        if (distance > radius) continue
        const height = lift + Math.sqrt(radius * radius - distance * distance)
        this.cover(y * this.width + x, owner, material, height)
      }
    }
  }

  cover(index, owner, material, height) {
    if (this.owners[index] === owner && this.heights[index] > height) return
    this.owners[index] = owner
    this.materials[index] = material
    this.heights[index] = height
  }

  ball(owner, material, circle, lift = 0) {
    this.capsule(owner, material, circle, circle, lift)
  }

  limb(owner, material, circles, lift = 0) {
    for (let i = 0; i + 1 < circles.length; i++) {
      this.capsule(owner, material, circles[i], circles[i + 1], lift)
    }
  }
}
