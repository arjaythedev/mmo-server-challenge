var te=`const PI = 3.14159265359;

// Material types
const MATERIAL_DIFFUSE = 0u;
const MATERIAL_SPECULAR = 1u;
const MATERIAL_EMISSIVE = 2u;

struct Camera {
  position: vec3f,
  _pad0: f32,
  direction: vec3f,
  _pad1: f32,
  up: vec3f,
  _pad2: f32,
  resolution: vec2f,
  fov: f32,
  _pad3: f32,
}

struct TriangleVerts {
  v0: vec3f,
  _pad0: f32,
  v1: vec3f,
  _pad1: f32,
  v2: vec3f,
  _pad2: f32,
}

struct TriangleAttribs {
  normal: vec3f,
  material_index: u32,
  uv0: vec2f,
  uv1: vec2f,
  uv2: vec2f,
  texture_index: i32,
  _pad3: f32,
}

// Atlas entry for texture lookup
struct AtlasEntry {
  x: f32,
  y: f32,
  width: f32,
  height: f32,
}

struct Material {
  albedo: vec3f,
  roughness: f32,
  emissive: vec3f,
  material_type: u32,
}

struct BVHNode {
  min_bounds: vec3f,
  left_child_or_first_tri: u32,
  max_bounds: vec3f,
  right_child_or_count: u32,
}

struct SceneInfo {
  triangle_count: u32,
  node_count: u32,
  frame: u32,
  max_bounces: u32,
  samples_per_pixel: u32,
  atlas_width: u32,
  atlas_height: u32,
  player_light_falloff: f32,
  player_light_color: vec3f,
  player_light_radius: f32,
  dynamic_tri_offset: u32,
  dynamic_tri_count: u32,
  light_count: u32,
  debug_mode: u32,
  dynamic_aabb_min: vec3f,
  debug_opacity: f32,
  dynamic_aabb_max: vec3f,
  debug_depth: u32,
  debug_window: u32,
  _pad4: u32,
  _pad5: u32,
  _pad6: u32,
}

struct HitInfo {
  t: f32,
  tri_index: u32,
  bary_u: f32,
  bary_v: f32,
  hit: bool,
  is_player_light: bool,
}

struct ResolvedHit {
  t: f32,
  normal: vec3f,
  material_index: u32,
  uv: vec2f,
  texture_index: i32,
  hit: bool,
  is_player_light: bool,
}

@group(0) @binding(0) var output: texture_storage_2d<rgba16float, write>;
@group(0) @binding(1) var<uniform> camera: Camera;
@group(0) @binding(2) var<storage, read> tri_verts: array<TriangleVerts>;
@group(0) @binding(3) var<storage, read> materials: array<Material>;
@group(0) @binding(4) var<storage, read> bvh_nodes: array<BVHNode>;
@group(0) @binding(5) var<uniform> scene_info: SceneInfo;
@group(0) @binding(6) var output_normal: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var output_depth: texture_storage_2d<r32float, write>;
@group(0) @binding(8) var texture_atlas: texture_2d<f32>;
@group(0) @binding(9) var atlas_sampler: sampler;
@group(0) @binding(10) var<storage, read> atlas_entries: array<AtlasEntry>;
@group(0) @binding(11) var<storage, read> tri_attribs: array<TriangleAttribs>;

struct LightInfo {
  tri_index: u32,
  area: f32,
}

@group(0) @binding(12) var<storage, read> lights: array<LightInfo>;

const MAX_STACK_SIZE = 32u;
const LEAF_FLAG = 0x80000000u;

// PCG random number generator
fn pcg(state: ptr<function, u32>) -> f32 {
  *state = *state * 747796405u + 2891336453u;
  let word = ((*state >> ((*state >> 28u) + 4u)) ^ *state) * 277803737u;
  return f32((word >> 22u) ^ word) / 4294967295.0;
}

// Seed RNG based on pixel and frame
fn rand_seed(pixel: vec2u, frame: u32) -> u32 {
  return pixel.x * 1973u + pixel.y * 9277u + frame * 26699u;
}

// Cosine-weighted hemisphere sampling
fn cosine_hemisphere(normal: vec3f, r1: f32, r2: f32) -> vec3f {
  let phi = 2.0 * PI * r1;
  let cos_theta = sqrt(r2);
  let sin_theta = sqrt(1.0 - r2);

  let x = cos(phi) * sin_theta;
  let y = sin(phi) * sin_theta;
  let z = cos_theta;

  // Build tangent space from normal
  var tangent: vec3f;
  if (abs(normal.y) > 0.999) {
    tangent = normalize(cross(vec3f(1.0, 0.0, 0.0), normal));
  } else {
    tangent = normalize(cross(vec3f(0.0, 1.0, 0.0), normal));
  }
  let bitangent = cross(normal, tangent);

  return tangent * x + bitangent * y + normal * z;
}

fn sample_triangle_point(v0: vec3f, v1: vec3f, v2: vec3f, r1: f32, r2: f32) -> vec3f {
  let sqrt_r1 = sqrt(r1);
  let u = 1.0 - sqrt_r1;
  let v = r2 * sqrt_r1;
  return v0 * u + v1 * v + v2 * (1.0 - u - v);
}

// Build orthonormal basis from normal
fn build_basis(normal: vec3f) -> mat3x3f {
  var tangent: vec3f;
  if (abs(normal.y) > 0.999) {
    tangent = normalize(cross(vec3f(1.0, 0.0, 0.0), normal));
  } else {
    tangent = normalize(cross(vec3f(0.0, 1.0, 0.0), normal));
  }
  let bitangent = cross(normal, tangent);
  return mat3x3f(tangent, bitangent, normal);
}

// GGX normal distribution function
fn ggx_d(n_dot_h: f32, roughness: f32) -> f32 {
  let a = roughness * roughness;
  let a2 = a * a;
  let d = n_dot_h * n_dot_h * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d);
}

// GGX geometry function (Smith)
fn ggx_g1(n_dot_v: f32, roughness: f32) -> f32 {
  let k = roughness * roughness / 2.0;
  return n_dot_v / (n_dot_v * (1.0 - k) + k);
}

fn ggx_g(n_dot_v: f32, n_dot_l: f32, roughness: f32) -> f32 {
  return ggx_g1(n_dot_v, roughness) * ggx_g1(n_dot_l, roughness);
}

// Fresnel-Schlick approximation
fn fresnel_schlick(cos_theta: f32, f0: vec3f) -> vec3f {
  return f0 + (1.0 - f0) * pow(1.0 - cos_theta, 5.0);
}

// Sample GGX distribution (importance sampling)
fn sample_ggx(normal: vec3f, roughness: f32, r1: f32, r2: f32) -> vec3f {
  let a = roughness * roughness;
  let a2 = a * a;

  // Sample spherical coordinates
  let phi = 2.0 * PI * r1;
  let cos_theta = sqrt((1.0 - r2) / (1.0 + (a2 - 1.0) * r2));
  let sin_theta = sqrt(1.0 - cos_theta * cos_theta);

  // Convert to Cartesian in tangent space
  let h_local = vec3f(
    cos(phi) * sin_theta,
    sin(phi) * sin_theta,
    cos_theta
  );

  // Transform to world space
  let basis = build_basis(normal);
  return normalize(basis * h_local);
}

// Reflect direction around normal
fn reflect_dir(incident: vec3f, normal: vec3f) -> vec3f {
  return incident - 2.0 * dot(incident, normal) * normal;
}

// Increase saturation of a color
fn saturate_color(color: vec3f, saturation: f32) -> vec3f {
  let luminance = dot(color, vec3f(0.299, 0.587, 0.114));
  return mix(vec3f(luminance), color, saturation);
}

// Sample texture from atlas with saturation boost
fn sample_texture(texture_index: i32, uv: vec2f, atlas_size: vec2f) -> vec4f {
  if (texture_index < 0) {
    return vec4f(1.0, 1.0, 1.0, 1.0);  // No texture, return white
  }

  let entry = atlas_entries[texture_index];

  // Calculate atlas UV with tiling
  let local_u = fract(uv.x);
  let local_v = fract(uv.y);

  let atlas_u = (entry.x + local_u * entry.width) / atlas_size.x;
  let atlas_v = (entry.y + local_v * entry.height) / atlas_size.y;

  var color = textureSampleLevel(texture_atlas, atlas_sampler, vec2f(atlas_u, atlas_v), 0.0);

  // Boost saturation (1.0 = normal, >1.0 = more saturated)
  // Extra boost for warm colors (reds/browns)
  let warmth = max(color.r - max(color.g, color.b), 0.0);
  let saturation_boost = 1.4 + warmth * 0.4;  // 1.4 base, up to 1.8 for warm colors

  color = vec4f(saturate_color(color.rgb, saturation_boost), color.a);

  return color;
}

// Triangle hit result with barycentric coordinates
struct TriangleHitResult {
  t: f32,
  u: f32,
  v: f32,
}

// Ray-Triangle intersection using Moller-Trumbore algorithm
fn intersect_triangle(ray_origin: vec3f, ray_dir: vec3f, v0: vec3f, v1: vec3f, v2: vec3f) -> f32 {
  let edge1 = v1 - v0;
  let edge2 = v2 - v0;
  let h = cross(ray_dir, edge2);
  let a = dot(edge1, h);

  if (abs(a) < 0.00001) {
    return -1.0;
  }

  let f = 1.0 / a;
  let s = ray_origin - v0;
  let u = f * dot(s, h);

  if (u < 0.0 || u > 1.0) {
    return -1.0;
  }

  let q = cross(s, edge1);
  let v = f * dot(ray_dir, q);

  if (v < 0.0 || u + v > 1.0) {
    return -1.0;
  }

  let t = f * dot(edge2, q);

  if (t > 0.0001) {
    return t;
  }

  return -1.0;
}

// Ray-Triangle intersection with barycentric coordinates for UV interpolation
fn intersect_triangle_uv(ray_origin: vec3f, ray_dir: vec3f, v0: vec3f, v1: vec3f, v2: vec3f) -> TriangleHitResult {
  var result: TriangleHitResult;
  result.t = -1.0;
  result.u = 0.0;
  result.v = 0.0;

  let edge1 = v1 - v0;
  let edge2 = v2 - v0;
  let h = cross(ray_dir, edge2);
  let a = dot(edge1, h);

  if (abs(a) < 0.00001) {
    return result;
  }

  let f = 1.0 / a;
  let s = ray_origin - v0;
  let u = f * dot(s, h);

  if (u < 0.0 || u > 1.0) {
    return result;
  }

  let q = cross(s, edge1);
  let v = f * dot(ray_dir, q);

  if (v < 0.0 || u + v > 1.0) {
    return result;
  }

  let t = f * dot(edge2, q);

  if (t > 0.0001) {
    result.t = t;
    result.u = u;
    result.v = v;
  }

  return result;
}

// Ray-AABB intersection
fn intersect_aabb(ray_origin: vec3f, ray_dir_inv: vec3f, box_min: vec3f, box_max: vec3f, max_t: f32) -> bool {
  let t1 = (box_min - ray_origin) * ray_dir_inv;
  let t2 = (box_max - ray_origin) * ray_dir_inv;

  let tmin = max(max(min(t1.x, t2.x), min(t1.y, t2.y)), min(t1.z, t2.z));
  let tmax = min(min(max(t1.x, t2.x), max(t1.y, t2.y)), max(t1.z, t2.z));

  return tmax >= tmin && tmin < max_t && tmax > 0.0;
}

fn is_leaf(node: BVHNode) -> bool {
  return (node.right_child_or_count & LEAF_FLAG) != 0u;
}

fn get_tri_count(node: BVHNode) -> u32 {
  return node.right_child_or_count & 0x7FFFFFFFu;
}

// Ray-AABB intersection returning t values for ordered traversal
fn intersect_aabb_t(ray_origin: vec3f, ray_dir_inv: vec3f, box_min: vec3f, box_max: vec3f) -> vec2f {
  let t1 = (box_min - ray_origin) * ray_dir_inv;
  let t2 = (box_max - ray_origin) * ray_dir_inv;

  let tmin = max(max(min(t1.x, t2.x), min(t1.y, t2.y)), min(t1.z, t2.z));
  let tmax = min(min(max(t1.x, t2.x), max(t1.y, t2.y)), max(t1.z, t2.z));

  return vec2f(tmin, tmax);
}

// Ray-sphere intersection, returns t or -1
fn intersect_sphere(ray_origin: vec3f, ray_dir: vec3f, center: vec3f, radius: f32) -> f32 {
  let oc = ray_origin - center;
  let b = dot(oc, ray_dir);
  let c = dot(oc, oc) - radius * radius;
  let disc = b * b - c;
  if (disc < 0.0) { return -1.0; }
  let sqrt_disc = sqrt(disc);
  var t = -b - sqrt_disc;
  if (t < 0.001) {
    t = -b + sqrt_disc;
  }
  if (t < 0.001) { return -1.0; }
  return t;
}

// Resolve attributes from closest hit (cold data lookup, done once per ray)
fn resolve_hit(hit: HitInfo) -> ResolvedHit {
  var r: ResolvedHit;
  r.t = hit.t;
  r.hit = hit.hit;
  r.is_player_light = hit.is_player_light;

  if (!hit.hit || hit.is_player_light) {
    r.material_index = 0u;
    r.uv = vec2f(0.0, 0.0);
    r.texture_index = -1;
    r.normal = vec3f(0.0);
    return r;
  }

  let attrib = tri_attribs[hit.tri_index];
  r.normal = attrib.normal;
  r.material_index = attrib.material_index;
  r.texture_index = attrib.texture_index;

  let w = 1.0 - hit.bary_u - hit.bary_v;
  r.uv = w * attrib.uv0 + hit.bary_u * attrib.uv1 + hit.bary_v * attrib.uv2;

  return r;
}

// Brute-force trace all triangles (no BVH)
fn trace_brute(ray_origin: vec3f, ray_dir: vec3f) -> HitInfo {
  var closest_hit: HitInfo;
  closest_hit.t = 1e30;
  closest_hit.hit = false;
  closest_hit.is_player_light = false;
  closest_hit.tri_index = 0u;
  closest_hit.bary_u = 0.0;
  closest_hit.bary_v = 0.0;

  for (var i = 0u; i < scene_info.triangle_count; i++) {
    let verts = tri_verts[i];
    let hit_result = intersect_triangle_uv(ray_origin, ray_dir, verts.v0, verts.v1, verts.v2);
    if (hit_result.t > 0.0 && hit_result.t < closest_hit.t) {
      closest_hit.t = hit_result.t;
      closest_hit.tri_index = i;
      closest_hit.bary_u = hit_result.u;
      closest_hit.bary_v = hit_result.v;
      closest_hit.hit = true;
    }
  }

  return closest_hit;
}

// Trace ray using BVH with ordered traversal (reads only verts \u2014 hot data)
fn trace_bvh_accel(ray_origin: vec3f, ray_dir: vec3f) -> HitInfo {
  var closest_hit: HitInfo;
  closest_hit.t = 1e30;
  closest_hit.hit = false;
  closest_hit.is_player_light = false;
  closest_hit.tri_index = 0u;
  closest_hit.bary_u = 0.0;
  closest_hit.bary_v = 0.0;

  let ray_dir_inv = 1.0 / ray_dir;

  var stack: array<u32, MAX_STACK_SIZE>;
  var stack_ptr = 0u;

  stack[0] = 0u;
  stack_ptr = 1u;

  while (stack_ptr > 0u) {
    stack_ptr -= 1u;
    let node_idx = stack[stack_ptr];
    let node = bvh_nodes[node_idx];

    if (!intersect_aabb(ray_origin, ray_dir_inv, node.min_bounds, node.max_bounds, closest_hit.t)) {
      continue;
    }

    if (is_leaf(node)) {
      let tri_count = get_tri_count(node);
      let first_tri = node.left_child_or_first_tri;

      for (var i = 0u; i < tri_count; i++) {
        let tri_idx = first_tri + i;
        let verts = tri_verts[tri_idx];
        let hit_result = intersect_triangle_uv(ray_origin, ray_dir, verts.v0, verts.v1, verts.v2);

        if (hit_result.t > 0.0 && hit_result.t < closest_hit.t) {
          closest_hit.t = hit_result.t;
          closest_hit.tri_index = tri_idx;
          closest_hit.bary_u = hit_result.u;
          closest_hit.bary_v = hit_result.v;
          closest_hit.hit = true;
        }
      }
    } else {
      let left_child = node.left_child_or_first_tri;
      let right_child = node.right_child_or_count;

      if (stack_ptr < MAX_STACK_SIZE - 1u) {
        let left_node = bvh_nodes[left_child];
        let right_node = bvh_nodes[right_child];

        let left_t = intersect_aabb_t(ray_origin, ray_dir_inv, left_node.min_bounds, left_node.max_bounds);
        let right_t = intersect_aabb_t(ray_origin, ray_dir_inv, right_node.min_bounds, right_node.max_bounds);

        let left_hit = left_t.y >= left_t.x && left_t.x < closest_hit.t && left_t.y > 0.0;
        let right_hit = right_t.y >= right_t.x && right_t.x < closest_hit.t && right_t.y > 0.0;

        if (left_hit && right_hit) {
          if (left_t.x < right_t.x) {
            stack[stack_ptr] = right_child;
            stack_ptr += 1u;
            stack[stack_ptr] = left_child;
            stack_ptr += 1u;
          } else {
            stack[stack_ptr] = left_child;
            stack_ptr += 1u;
            stack[stack_ptr] = right_child;
            stack_ptr += 1u;
          }
        } else if (left_hit) {
          stack[stack_ptr] = left_child;
          stack_ptr += 1u;
        } else if (right_hit) {
          stack[stack_ptr] = right_child;
          stack_ptr += 1u;
        }
      }
    }
  }

  return closest_hit;
}

// Unified trace: BVH for static geometry, then brute-force dynamic triangles + player light sphere
fn trace_scene(ray_origin: vec3f, ray_dir: vec3f, bounce: u32) -> HitInfo {
  var hit: HitInfo;
  if (scene_info.node_count == 0u) {
    hit = trace_brute(ray_origin, ray_dir);
  } else {
    hit = trace_bvh_accel(ray_origin, ray_dir);
  }

  // Test dynamic (non-BVH) triangles \u2014 AABB early-out, first 2 bounces (visibility + shadow)
  if (bounce < 2u && scene_info.dynamic_tri_count > 0u && intersect_aabb(ray_origin, 1.0 / ray_dir, scene_info.dynamic_aabb_min, scene_info.dynamic_aabb_max, hit.t)) {
    for (var i = 0u; i < scene_info.dynamic_tri_count; i++) {
      let tri_idx = scene_info.dynamic_tri_offset + i;
      let verts = tri_verts[tri_idx];
      let hit_result = intersect_triangle_uv(ray_origin, ray_dir, verts.v0, verts.v1, verts.v2);
      if (hit_result.t > 0.0 && hit_result.t < hit.t) {
        hit.t = hit_result.t;
        hit.tri_index = tri_idx;
        hit.bary_u = hit_result.u;
        hit.bary_v = hit_result.v;
        hit.hit = true;
      }
    }
  }

  // Player light sphere \u2014 emissive sphere at camera position
  // Only test if ray origin is outside the sphere (skip primary rays from camera)
  if (scene_info.player_light_radius > 0.0 && length(ray_origin - camera.position) > scene_info.player_light_radius + 0.01) {
    let sphere_t = intersect_sphere(ray_origin, ray_dir, camera.position, scene_info.player_light_radius);
    if (sphere_t > 0.0 && sphere_t < hit.t) {
      hit.t = sphere_t;
      hit.hit = true;
      hit.is_player_light = true;
    }
  }

  return hit;
}

// Generate camera ray for a given pixel
fn generate_ray(pixel: vec2f) -> vec3f {
  let aspect = camera.resolution.x / camera.resolution.y;
  let fov_scale = tan(camera.fov * 0.5);

  let ndc = vec2f(
    (2.0 * pixel.x / camera.resolution.x - 1.0) * aspect * fov_scale,
    (1.0 - 2.0 * pixel.y / camera.resolution.y) * fov_scale
  );

  let forward = normalize(camera.direction);
  let right = normalize(cross(forward, camera.up));
  let up = cross(right, forward);

  return normalize(forward + right * ndc.x + up * ndc.y);
}

// --- Debug visualisation ---

fn heatmap(value: f32, max_value: f32) -> vec3f {
  let t = clamp(value / max_value, 0.0, 1.0);
  if (t < 0.25) {
    let s = t / 0.25;
    return vec3f(0.0, s, 1.0);
  } else if (t < 0.5) {
    let s = (t - 0.25) / 0.25;
    return vec3f(0.0, 1.0, 1.0 - s);
  } else if (t < 0.75) {
    let s = (t - 0.5) / 0.25;
    return vec3f(s, 1.0, 0.0);
  } else {
    let s = (t - 0.75) / 0.25;
    return vec3f(1.0, 1.0 - s, 0.0);
  }
}

struct DebugHitInfo {
  hit: HitInfo,
  nodes_visited: u32,
  leaf_depth: u32,
  leaf_tri_count: u32,
}

fn trace_bvh_debug(ray_origin: vec3f, ray_dir: vec3f) -> DebugHitInfo {
  var result: DebugHitInfo;
  result.nodes_visited = 0u;
  result.leaf_depth = 0u;
  result.leaf_tri_count = 0u;
  result.hit.t = 1e30;
  result.hit.hit = false;
  result.hit.is_player_light = false;
  result.hit.tri_index = 0u;
  result.hit.bary_u = 0.0;
  result.hit.bary_v = 0.0;

  let ray_dir_inv = 1.0 / ray_dir;

  var stack: array<u32, MAX_STACK_SIZE>;
  var depth_stack: array<u32, MAX_STACK_SIZE>;
  var stack_ptr = 0u;

  stack[0] = 0u;
  depth_stack[0] = 0u;
  stack_ptr = 1u;

  while (stack_ptr > 0u) {
    stack_ptr -= 1u;
    let node_idx = stack[stack_ptr];
    let current_depth = depth_stack[stack_ptr];
    let node = bvh_nodes[node_idx];

    result.nodes_visited += 1u;

    if (!intersect_aabb(ray_origin, ray_dir_inv, node.min_bounds, node.max_bounds, result.hit.t)) {
      continue;
    }

    if (is_leaf(node)) {
      let tri_count = get_tri_count(node);
      let first_tri = node.left_child_or_first_tri;

      for (var i = 0u; i < tri_count; i++) {
        let tri_idx = first_tri + i;
        let verts = tri_verts[tri_idx];
        let hit_result = intersect_triangle_uv(ray_origin, ray_dir, verts.v0, verts.v1, verts.v2);

        if (hit_result.t > 0.0 && hit_result.t < result.hit.t) {
          result.hit.t = hit_result.t;
          result.hit.hit = true;
          result.hit.tri_index = tri_idx;
          result.hit.bary_u = hit_result.u;
          result.hit.bary_v = hit_result.v;
          result.leaf_depth = current_depth;
          result.leaf_tri_count = tri_count;
        }
      }
    } else {
      let left_child = node.left_child_or_first_tri;
      let right_child = node.right_child_or_count;

      if (stack_ptr < MAX_STACK_SIZE - 1u) {
        stack[stack_ptr] = left_child;
        depth_stack[stack_ptr] = current_depth + 1u;
        stack_ptr += 1u;
        stack[stack_ptr] = right_child;
        depth_stack[stack_ptr] = current_depth + 1u;
        stack_ptr += 1u;
      }
    }
  }

  return result;
}

fn trace_aabb_wireframe(ray_origin: vec3f, ray_dir: vec3f, target_depth: u32) -> f32 {
  let ray_dir_inv = 1.0 / ray_dir;

  var stack: array<u32, MAX_STACK_SIZE>;
  var depth_stack: array<u32, MAX_STACK_SIZE>;
  var stack_ptr = 0u;
  var wireframe = 0.0;

  stack[0] = 0u;
  depth_stack[0] = 0u;
  stack_ptr = 1u;

  while (stack_ptr > 0u) {
    stack_ptr -= 1u;
    let node_idx = stack[stack_ptr];
    let current_depth = depth_stack[stack_ptr];
    let node = bvh_nodes[node_idx];

    let t_vals = intersect_aabb_t(ray_origin, ray_dir_inv, node.min_bounds, node.max_bounds);
    let hit_aabb = t_vals.y >= t_vals.x && t_vals.y > 0.0;

    if (!hit_aabb) { continue; }

    if (current_depth == target_depth) {
      let t_enter = max(t_vals.x, 0.001);
      let hit_point = ray_origin + ray_dir * t_enter;
      let box_size = node.max_bounds - node.min_bounds;
      let local = (hit_point - node.min_bounds) / max(box_size, vec3f(0.001));

      let edge_threshold = 0.02;
      let near_x = local.x < edge_threshold || local.x > (1.0 - edge_threshold);
      let near_y = local.y < edge_threshold || local.y > (1.0 - edge_threshold);
      let near_z = local.z < edge_threshold || local.z > (1.0 - edge_threshold);

      if ((near_x && near_y) || (near_x && near_z) || (near_y && near_z)) {
        wireframe = 1.0;
      }
      continue;
    }

    if (!is_leaf(node) && current_depth < target_depth) {
      let left_child = node.left_child_or_first_tri;
      let right_child = node.right_child_or_count;

      if (stack_ptr < MAX_STACK_SIZE - 1u) {
        stack[stack_ptr] = left_child;
        depth_stack[stack_ptr] = current_depth + 1u;
        stack_ptr += 1u;
        stack[stack_ptr] = right_child;
        depth_stack[stack_ptr] = current_depth + 1u;
        stack_ptr += 1u;
      }
    }
  }

  return wireframe;
}

struct DebugResult {
  color: vec3f,
  wire: f32, // 0.0 = no wireframe, 1.0 = wireframe line
}

fn compute_debug_color(ray_origin: vec3f, ray_dir: vec3f) -> DebugResult {
  var result: DebugResult;
  result.color = vec3f(0.0);
  result.wire = 0.0;

  if (scene_info.debug_mode == 1u) {
    let debug_hit = trace_bvh_debug(ray_origin, ray_dir);
    if (debug_hit.hit.hit) {
      result.color = heatmap(f32(debug_hit.nodes_visited), 100.0);
    }
  } else if (scene_info.debug_mode == 2u) {
    let debug_hit = trace_bvh_debug(ray_origin, ray_dir);
    if (debug_hit.hit.hit) {
      result.color = heatmap(f32(debug_hit.leaf_depth), 20.0);
    }
  } else if (scene_info.debug_mode == 3u) {
    let debug_hit = trace_bvh_debug(ray_origin, ray_dir);
    if (debug_hit.hit.hit) {
      result.color = heatmap(f32(debug_hit.leaf_tri_count), 16.0);
    }
  } else if (scene_info.debug_mode == 4u) {
    let debug_hit = trace_bvh_debug(ray_origin, ray_dir);
    var base_color = vec3f(0.0);
    if (debug_hit.hit.hit) {
      let hit = resolve_hit(debug_hit.hit);
      var n = hit.normal;
      if (dot(ray_dir, n) > 0.0) { n = -n; }
      let ndl = max(dot(n, normalize(vec3f(1.0, 1.0, -1.0))), 0.1);
      base_color = vec3f(ndl * 0.7);
    }
    result.wire = trace_aabb_wireframe(ray_origin, ray_dir, scene_info.debug_depth);
    result.color = mix(base_color, vec3f(0.0, 1.0, 0.0), result.wire);
  }

  return result;
}

// Path trace a single ray, optionally outputting primary hit info for G-buffer
fn path_trace(ray_origin_in: vec3f, ray_dir_in: vec3f, rng_state: ptr<function, u32>, out_normal: ptr<function, vec3f>, out_depth: ptr<function, f32>) -> vec3f {
  var ray_origin = ray_origin_in;
  var ray_dir = ray_dir_in;
  var throughput = vec3f(1.0);
  var radiance = vec3f(0.0);
  var last_bsdf_pdf = 0.0;
  var last_was_specular = true;

  for (var bounce = 0u; bounce < scene_info.max_bounces; bounce++) {
    let raw_hit = trace_scene(ray_origin, ray_dir, bounce);

    if (!raw_hit.hit) {
      // Miss - return background (dark for indoor scene)
      break;
    }

    // Resolve attributes from cold buffer (once per bounce, only for closest hit)
    let hit = resolve_hit(raw_hit);

    // Output primary hit info for G-buffer on first bounce
    if (bounce == 0u) {
      if (hit.is_player_light) {
        let sphere_hit_pos = ray_origin + ray_dir * hit.t;
        *out_normal = normalize(sphere_hit_pos - camera.position);
      } else {
        var pn = hit.normal;
        if (dot(ray_dir, pn) > 0.0) {
          pn = -pn;
        }
        *out_normal = pn;
      }
      *out_depth = hit.t;
    }

    // Player light sphere hit \u2014 treat as emissive and stop
    if (hit.is_player_light) {
      radiance += throughput * scene_info.player_light_color;
      break;
    }

    // Get material properties
    let mat = materials[hit.material_index];

    // Sample texture if available
    let atlas_size = vec2f(f32(scene_info.atlas_width), f32(scene_info.atlas_height));
    let tex_color = sample_texture(hit.texture_index, hit.uv, atlas_size);

    // Combine texture color with material
    var surface_color: vec3f;
    if (hit.texture_index >= 0) {
      let brightness = (mat.albedo.x + mat.albedo.y + mat.albedo.z) / 3.0;
      surface_color = tex_color.rgb * brightness;
    } else {
      surface_color = mat.albedo;
    }

    // Handle emissive surfaces with MIS weighting
    if (mat.material_type == MATERIAL_EMISSIVE) {
      var w = 1.0;
      // Apply MIS weight for BSDF-sampled diffuse bounces that hit a light
      if (!last_was_specular && scene_info.light_count > 0u && bounce > 0u) {
        let ev = tri_verts[raw_hit.tri_index];
        let e1 = ev.v1 - ev.v0;
        let e2 = ev.v2 - ev.v0;
        let tri_area = 0.5 * length(cross(e1, e2));
        let cos_light = max(abs(dot(hit.normal, -ray_dir)), 0.001);
        let p_light = (hit.t * hit.t) / (f32(scene_info.light_count) * tri_area * max(cos_light, 0.001));
        let p_bsdf = last_bsdf_pdf;
        w = p_bsdf / (0.5 * (p_bsdf + p_light));
      }
      radiance += throughput * mat.emissive * w;
      break;
    }
    radiance += throughput * mat.emissive;

    // Calculate hit position
    let hit_pos = ray_origin + ray_dir * hit.t;

    // Ensure we're on the correct side of the surface
    var normal = hit.normal;
    if (dot(ray_dir, normal) > 0.0) {
      normal = -normal;
    }

    let room_fill = (0.61 + 0.18 * max(normal.y, 0.0)) * mat.albedo.x;
    radiance += throughput * surface_color * vec3f(0.96, 0.86, 0.77) * room_fill;

    // Handle different material types
    if (mat.material_type == MATERIAL_SPECULAR) {
      // Specular/metallic material with GGX microfacet model
      let roughness = max(mat.roughness, 0.001);  // Clamp to avoid singularities

      if (roughness < 0.01) {
        // Perfect mirror reflection
        ray_dir = reflect_dir(ray_dir, normal);
        throughput *= surface_color;
      } else {
        // GGX importance sampling
        let r1 = pcg(rng_state);
        let r2 = pcg(rng_state);

        // Sample microfacet normal (half vector)
        let h = sample_ggx(normal, roughness, r1, r2);

        // Reflect view direction around half vector
        let new_dir = reflect_dir(ray_dir, h);

        // Check if reflection is valid (above surface)
        if (dot(new_dir, normal) <= 0.0) {
          break;
        }

        // Calculate BRDF terms
        let n_dot_l = max(dot(normal, new_dir), 0.001);
        let n_dot_v = max(dot(normal, -ray_dir), 0.001);
        let n_dot_h = max(dot(normal, h), 0.001);
        let v_dot_h = max(dot(-ray_dir, h), 0.001);

        // Fresnel (using surface color as F0 for metals)
        let f = fresnel_schlick(v_dot_h, surface_color);

        // Geometry term
        let g = ggx_g(n_dot_v, n_dot_l, roughness);

        // For importance sampling GGX, the weight is:
        // f * g * v_dot_h / (n_dot_h * n_dot_v)
        let weight = f * g * v_dot_h / (n_dot_h * n_dot_v);

        throughput *= weight;
        ray_dir = new_dir;
      }

      ray_origin = hit_pos + normal * 0.001;
      last_was_specular = true;
    } else {
      // Diffuse material with MIS (light sampling + BSDF sampling)
      throughput *= surface_color;
      ray_origin = hit_pos + normal * 0.001;
      last_was_specular = false;

      let r1 = pcg(rng_state);
      let r2 = pcg(rng_state);
      var use_light_dir = false;

      if (scene_info.light_count > 0u && pcg(rng_state) < 0.5) {
        // Light-directed sampling
        let light_idx = min(u32(pcg(rng_state) * f32(scene_info.light_count)), scene_info.light_count - 1u);
        let light = lights[light_idx];
        let lv = tri_verts[light.tri_index];
        let la = tri_attribs[light.tri_index];
        let light_point = sample_triangle_point(lv.v0, lv.v1, lv.v2, r1, r2);

        let to_light = light_point - ray_origin;
        let dist_sq = dot(to_light, to_light);
        let dist = sqrt(dist_sq);
        let light_dir = to_light / dist;
        let cos_theta = dot(normal, light_dir);
        let cos_light = abs(dot(la.normal, -light_dir));

        if (cos_theta > 0.0 && cos_light > 0.0) {
          let p_light = dist_sq / (f32(scene_info.light_count) * light.area * max(cos_light, 0.001));
          let p_bsdf = cos_theta / PI;
          // One-sample MIS: throughput = (cos/PI) / (0.5*(p_light+p_bsdf))
          throughput *= (cos_theta / PI) / (0.5 * (p_light + p_bsdf));
          ray_dir = light_dir;
          use_light_dir = true;
          // Mark as light-sampled so emissive handler skips MIS weight (already applied)
          last_was_specular = true;
        }
      }

      if (!use_light_dir) {
        // Standard cosine-weighted hemisphere
        ray_dir = cosine_hemisphere(normal, r1, r2);
        last_bsdf_pdf = max(dot(normal, ray_dir), 0.001) / PI;
      }
    }

    // Russian roulette for path termination (after a few bounces)
    if (bounce > 2u) {
      let p = max(throughput.x, max(throughput.y, throughput.z));
      if (pcg(rng_state) > p) {
        break;
      }
      throughput /= p;
    }
  }

  return radiance;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3u) {
  let dims = textureDimensions(output);

  if (global_id.x >= dims.x || global_id.y >= dims.y) {
    return;
  }

  // --- Debug visualisation modes ---
  // Window mode: debug only in top-left quarter; fullscreen: debug everywhere
  let debug_active = scene_info.debug_mode > 0u;
  let window_size = vec2u(dims.x / 3u, dims.y / 3u);
  let in_debug_window = scene_info.debug_window > 0u
    && global_id.x < window_size.x && global_id.y < window_size.y;
  let is_debug_pixel = debug_active && (scene_info.debug_window == 0u || in_debug_window);
  let is_window_border = debug_active && scene_info.debug_window > 0u
    && (global_id.x == window_size.x || global_id.y == window_size.y)
    && global_id.x <= window_size.x && global_id.y <= window_size.y;

  if (is_debug_pixel && scene_info.debug_opacity >= 1.0) {
    // Fully opaque debug \u2014 skip path tracing entirely (fast path)
    var debug_pixel = vec2f(f32(global_id.x) + 0.5, f32(global_id.y) + 0.5);
    if (scene_info.debug_window > 0u) {
      // Scale pixel coords so full scene fits in window
      debug_pixel = debug_pixel * vec2f(f32(dims.x), f32(dims.y)) / vec2f(f32(window_size.x), f32(window_size.y));
    }
    let ray_origin = camera.position;
    let ray_dir = generate_ray(debug_pixel);
    let debug_result = compute_debug_color(ray_origin, ray_dir);

    textureStore(output, global_id.xy, vec4f(debug_result.color, 0.0));
    textureStore(output_normal, global_id.xy, vec4f(0.0, 1.0, 0.0, 1.0));
    textureStore(output_depth, global_id.xy, vec4f(1e30, 0.0, 0.0, 0.0));
    return;
  }
  if (is_window_border) {
    textureStore(output, global_id.xy, vec4f(1.0, 1.0, 1.0, 0.0));
    textureStore(output_normal, global_id.xy, vec4f(0.0, 1.0, 0.0, 1.0));
    textureStore(output_depth, global_id.xy, vec4f(1e30, 0.0, 0.0, 0.0));
    return;
  }

  // Initialize RNG
  var rng_state = rand_seed(global_id.xy, scene_info.frame);

  let samples_per_pixel = scene_info.samples_per_pixel;

  var color = vec3f(0.0);
  var color_sq = vec3f(0.0);
  var primary_normal = vec3f(0.0);
  var primary_depth = 1e30;

  for (var s = 0u; s < samples_per_pixel; s++) {
    // Add sub-pixel jitter for anti-aliasing
    let jitter_x = pcg(&rng_state) - 0.5;
    let jitter_y = pcg(&rng_state) - 0.5;
    let pixel = vec2f(f32(global_id.x) + 0.5 + jitter_x, f32(global_id.y) + 0.5 + jitter_y);

    let ray_origin = camera.position;
    let ray_dir = generate_ray(pixel);

    // Path trace and accumulate (first sample also outputs G-buffer data)
    var sample_normal = vec3f(0.0);
    var sample_depth = 1e30;
    let sample_color = path_trace(ray_origin, ray_dir, &rng_state, &sample_normal, &sample_depth);
    // Clamp individual samples to prevent firefly variance
    let clamped_sample = clamp(sample_color, vec3f(0.0), vec3f(5.0));
    color += clamped_sample;
    color_sq += clamped_sample * clamped_sample;

    if (s == 0u) {
      primary_normal = sample_normal;
      primary_depth = sample_depth;
    }
  }

  // Average samples
  let n = f32(samples_per_pixel);
  color /= n;

  // Per-pixel luminance variance (for variance-guided denoising)
  let variance = max(color_sq / n - color * color, vec3f(0.0));
  let lum_variance = dot(variance, vec3f(0.299, 0.587, 0.114));

  // Write G-buffer
  textureStore(output_normal, global_id.xy, vec4f(primary_normal, 1.0));
  textureStore(output_depth, global_id.xy, vec4f(primary_depth, 0.0, 0.0, 0.0));

  // Blend debug overlay if active with opacity < 1.0
  if (is_debug_pixel && scene_info.debug_opacity < 1.0) {
    var dbg_pixel = vec2f(f32(global_id.x) + 0.5, f32(global_id.y) + 0.5);
    if (scene_info.debug_window > 0u) {
      dbg_pixel = dbg_pixel * vec2f(f32(dims.x), f32(dims.y)) / vec2f(f32(window_size.x), f32(window_size.y));
    }
    let debug_result = compute_debug_color(camera.position, generate_ray(dbg_pixel));
    // Wireframe lines stay fully opaque in overlay mode; scene fades at debug_opacity
    let effective_opacity = max(debug_result.wire, scene_info.debug_opacity);
    color = mix(color, debug_result.color, effective_opacity);
  }

  // Output averaged sample with variance in alpha
  textureStore(output, global_id.xy, vec4f(color, lum_variance));
}
`;var re=`// Configurable denoiser with two modes:
// Mode 0: \xC0-trous wavelet (edge-aware blur \u2014 smoother but softer)
// Mode 1: Outlier rejection (only clamps statistical outliers \u2014 sharper)

struct DenoiseParams {
  step_size: u32,
  sigma_color: f32,
  sigma_normal: f32,
  mode: u32,  // 0 = \xE0-trous, 1 = outlier rejection
}

@group(0) @binding(0) var input_color: texture_2d<f32>;
@group(0) @binding(1) var input_normal: texture_2d<f32>;
@group(0) @binding(2) var input_depth: texture_2d<f32>;
@group(0) @binding(3) var output_color: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var<uniform> params: DenoiseParams;

// ---- \xC0-trous wavelet ----

const KERNEL_SIZE = 5;
const kernel_weights = array<f32, 5>(
  1.0 / 16.0,
  4.0 / 16.0,
  6.0 / 16.0,
  4.0 / 16.0,
  1.0 / 16.0
);

fn denoise_atrous(center_coord: vec2i, dims: vec2u) -> vec4f {
  let step = i32(params.step_size);
  let center_data = textureLoad(input_color, center_coord, 0);
  let center_color = center_data.rgb;
  let center_variance = center_data.a;
  let center_normal = textureLoad(input_normal, center_coord, 0).rgb;
  let center_depth = textureLoad(input_depth, center_coord, 0).r;

  if (center_depth > 1e20) {
    return center_data;
  }

  // --- Compute spatial variance from 3x3 immediate neighbourhood ---
  // Provides a noise estimate that works even at 1 spp where per-pixel variance is zero.
  var local_sum = vec3f(0.0);
  var local_sum_sq = vec3f(0.0);
  var local_count = 0.0;

  for (var sy = -1; sy <= 1; sy++) {
    for (var sx = -1; sx <= 1; sx++) {
      let local_coord = clamp(center_coord + vec2i(sx, sy), vec2i(0), vec2i(dims) - 1);
      let local_col = textureLoad(input_color, local_coord, 0).rgb;

      // Only include geometrically similar neighbours
      let local_normal = textureLoad(input_normal, local_coord, 0).rgb;
      let local_depth = textureLoad(input_depth, local_coord, 0).r;
      let n_sim = dot(center_normal, local_normal);
      let d_diff = abs(center_depth - local_depth) / max(center_depth, 0.001);

      if (n_sim > 0.9 && d_diff < 0.1) {
        local_sum += local_col;
        local_sum_sq += local_col * local_col;
        local_count += 1.0;
      }
    }
  }

  var spatial_variance = 0.0;
  if (local_count > 1.0) {
    let local_mean = local_sum / local_count;
    let local_var = max(local_sum_sq / local_count - local_mean * local_mean, vec3f(0.0));
    spatial_variance = dot(local_var, vec3f(0.299, 0.587, 0.114));
  }

  // Use the larger of path tracer variance and spatial variance
  let effective_variance = max(center_variance, spatial_variance);

  // --- Main \xE0-trous filter loop ---
  var sum_color = vec3f(0.0);
  var sum_variance = 0.0;
  var sum_weight = 0.0;

  for (var j = 0; j < KERNEL_SIZE; j++) {
    for (var i = 0; i < KERNEL_SIZE; i++) {
      let offset = vec2i(i - 2, j - 2) * step;
      let sample_coord = clamp(center_coord + offset, vec2i(0), vec2i(dims) - 1);

      let sample_data = textureLoad(input_color, sample_coord, 0);
      let sample_color = sample_data.rgb;
      let sample_variance = sample_data.a;
      let sample_normal = textureLoad(input_normal, sample_coord, 0).rgb;
      let sample_depth = textureLoad(input_depth, sample_coord, 0).r;

      let spatial_weight = kernel_weights[i] * kernel_weights[j];

      // Normal similarity
      let normal_dot = max(0.0, dot(center_normal, sample_normal));
      let normal_weight = pow(normal_dot, 128.0);

      // Depth similarity (relative to distance \u2014 far surfaces get more tolerance)
      let relative_depth_diff = abs(center_depth - sample_depth) / max(center_depth, 0.001);
      let depth_weight = exp(-relative_depth_diff * relative_depth_diff * 100.0);

      // Variance-guided color similarity
      let noise_estimate = sqrt(max(effective_variance, 0.0));
      //let adaptive_sigma = max(noise_estimate * params.sigma_color, 0.0001);
      let adaptive_sigma = clamp(noise_estimate * params.sigma_color, 0.01, 0.5);
      let color_diff = length(center_color - sample_color);
      let color_weight = 1.0; //exp(-color_diff * color_diff / (2.0 * adaptive_sigma * adaptive_sigma));

      let weight = spatial_weight * normal_weight * depth_weight * color_weight;
      sum_color += sample_color * weight;
      sum_variance += sample_variance * weight;
      sum_weight += weight;
    }
  }

  if (sum_weight > 0.0001) {
    let filtered_variance = sum_variance / sum_weight;
    let output_variance = max(filtered_variance, spatial_variance * 0.5);
    return vec4f(sum_color / sum_weight, output_variance);
  }
  return center_data;
}

// ---- Median filter (edge-aware) ----
// Sorts per-channel across geometrically similar neighbors.
// Median is robust to outliers \u2014 texture detail passes through untouched.

// Partial sort to find median of up to 9 values
// We only need the middle element, so we use a selection approach
fn median3(a: f32, b: f32, c: f32) -> f32 {
  return max(min(a, b), min(max(a, b), c));
}

fn denoise_median(center_coord: vec2i, dims: vec2u) -> vec4f {
  let step = i32(params.step_size);
  let center_data = textureLoad(input_color, center_coord, 0);
  let center_normal = textureLoad(input_normal, center_coord, 0).rgb;
  let center_depth = textureLoad(input_depth, center_coord, 0).r;

  if (center_depth > 1e20) {
    return center_data;
  }

  // Gather up to 9 samples from geometrically similar neighbors
  var r_vals: array<f32, 9>;
  var g_vals: array<f32, 9>;
  var b_vals: array<f32, 9>;
  var n = 0u;

  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let sample_coord = clamp(center_coord + vec2i(dx, dy) * step, vec2i(0), vec2i(dims) - 1);

      let sample_normal = textureLoad(input_normal, sample_coord, 0).rgb;
      let sample_depth = textureLoad(input_depth, sample_coord, 0).r;

      let normal_sim = dot(center_normal, sample_normal);
      let depth_diff = abs(center_depth - sample_depth) / max(center_depth, 0.001);

      if (normal_sim > 0.85 && depth_diff < 0.15) {
        let col = textureLoad(input_color, sample_coord, 0).rgb;
        r_vals[n] = col.r;
        g_vals[n] = col.g;
        b_vals[n] = col.b;
        n += 1u;
      }
    }
  }

  // Need at least 3 samples for meaningful median
  if (n < 3u) {
    return center_data;
  }

  // Bubble sort (small N, runs fast on GPU)
  for (var i = 0u; i < n; i++) {
    for (var j = i + 1u; j < n; j++) {
      if (r_vals[j] < r_vals[i]) { let tmp = r_vals[i]; r_vals[i] = r_vals[j]; r_vals[j] = tmp; }
      if (g_vals[j] < g_vals[i]) { let tmp = g_vals[i]; g_vals[i] = g_vals[j]; g_vals[j] = tmp; }
      if (b_vals[j] < b_vals[i]) { let tmp = b_vals[i]; b_vals[i] = b_vals[j]; b_vals[j] = tmp; }
    }
  }

  let mid = n / 2u;
  let median_color = vec3f(r_vals[mid], g_vals[mid], b_vals[mid]);

  return vec4f(median_color, center_data.a);
}

// ---- Adaptive (variance-guided) ----
// Only smooths pixels that the path tracer flagged as uncertain.
// Clean texture pixels (low variance) pass through completely untouched.

fn denoise_adaptive(center_coord: vec2i, dims: vec2u) -> vec4f {
  let step = i32(params.step_size);
  let center_data = textureLoad(input_color, center_coord, 0);
  let center_color = center_data.rgb;
  let center_variance = center_data.a;
  let center_normal = textureLoad(input_normal, center_coord, 0).rgb;
  let center_depth = textureLoad(input_depth, center_coord, 0).r;

  if (center_depth > 1e20) {
    return center_data;
  }

  // How noisy is this pixel? Map variance to a 0-1 blend factor.
  // Low variance = confident = keep original. High variance = noisy = filter.
  let noise_level = clamp(sqrt(center_variance) * 4.0, 0.0, 1.0);

  // If pixel is clean, skip filtering entirely
  if (noise_level < 0.05) {
    return center_data;
  }

  // Compute edge-aware neighborhood mean (G-buffer guided)
  var sum_color = vec3f(0.0);
  var sum_weight = 0.0;

  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let sample_coord = clamp(center_coord + vec2i(dx, dy) * step, vec2i(0), vec2i(dims) - 1);

      let sample_normal = textureLoad(input_normal, sample_coord, 0).rgb;
      let sample_depth = textureLoad(input_depth, sample_coord, 0).r;

      // Geometric edge weight \u2014 only average within the same surface
      let normal_sim = max(0.0, dot(center_normal, sample_normal));
      let depth_diff = abs(center_depth - sample_depth) / max(center_depth, 0.001);
      let geo_weight = select(0.0, 1.0, normal_sim > 0.8 && depth_diff < 0.15);

      if (geo_weight > 0.0) {
        let sample_data = textureLoad(input_color, sample_coord, 0);
        // Weight by inverse variance \u2014 trust cleaner neighbors more
        let sample_confidence = 1.0 / (1.0 + sample_data.a * 10.0);
        let w = geo_weight * sample_confidence;
        sum_color += sample_data.rgb * w;
        sum_weight += w;
      }
    }
  }

  if (sum_weight < 0.001) {
    return center_data;
  }

  let filtered = sum_color / sum_weight;

  // Blend: noisy pixels use filtered result, clean pixels keep original
  let result = mix(center_color, filtered, noise_level);

  // Reduce variance estimate after filtering
  let new_variance = center_variance * (1.0 - noise_level * 0.5);

  return vec4f(result, new_variance);
}

// ---- Entry point ----

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3u) {
  let dims = textureDimensions(input_color);

  if (global_id.x >= dims.x || global_id.y >= dims.y) {
    return;
  }

  let center_coord = vec2i(global_id.xy);

  var result: vec4f;
  if (params.mode == 0u) {
    result = denoise_atrous(center_coord, dims);
  } else if (params.mode == 1u) {
    result = denoise_median(center_coord, dims);
  } else {
    result = denoise_adaptive(center_coord, dims);
  }

  textureStore(output_color, center_coord, result);
}
`;var ie=`// Temporal reprojection shader
// Blends current noisy frame with reprojected history for progressive accumulation.
// Static camera: true 1/N Monte Carlo averaging.
// Moving camera: conservative blend with YCoCg neighbourhood clamping.

struct TemporalParams {
  screen_width: f32,
  screen_height: f32,
  moving_blend_factor: f32, // Current frame weight when camera is moving (0.05 = 5%)
  depth_threshold: f32,     // Relative depth threshold for disocclusion
  static_frame_count: u32,  // Frames camera has been static (0 = moving)
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
}

struct CameraMatrices {
  inv_view_proj: mat4x4f,
  prev_view_proj: mat4x4f,
}

@group(0) @binding(0) var current_color: texture_2d<f32>;
@group(0) @binding(1) var current_depth: texture_2d<f32>;
@group(0) @binding(2) var current_normal: texture_2d<f32>;
@group(0) @binding(3) var history_color: texture_2d<f32>;
@group(0) @binding(4) var history_depth: texture_2d<f32>;
@group(0) @binding(5) var output: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var<uniform> params: TemporalParams;
@group(0) @binding(7) var<uniform> matrices: CameraMatrices;

// --- Colour space conversion ---

fn rgb_to_ycocg(rgb: vec3f) -> vec3f {
  let y  =  0.25 * rgb.r + 0.5 * rgb.g + 0.25 * rgb.b;
  let co =  0.5  * rgb.r                - 0.5  * rgb.b;
  let cg = -0.25 * rgb.r + 0.5 * rgb.g - 0.25 * rgb.b;
  return vec3f(y, co, cg);
}

fn ycocg_to_rgb(ycocg: vec3f) -> vec3f {
  let y  = ycocg.x;
  let co = ycocg.y;
  let cg = ycocg.z;
  return vec3f(y + co - cg, y + cg, y - co - cg);
}

// --- World position reconstruction ---

fn reconstruct_world_pos(pixel: vec2f, depth: f32) -> vec3f {
  let ndc = vec2f(
    (pixel.x / params.screen_width) * 2.0 - 1.0,
    1.0 - (pixel.y / params.screen_height) * 2.0
  );

  let clip = vec4f(ndc, 0.0, 1.0);
  let view_dir = matrices.inv_view_proj * clip;
  // Ray tracer uses normalized direction, so normalize here to match
  let ray_dir = normalize(view_dir.xyz / view_dir.w);

  let cam_pos_h = matrices.inv_view_proj * vec4f(0.0, 0.0, 0.0, 1.0);
  let cam_pos = cam_pos_h.xyz / cam_pos_h.w;

  return cam_pos + ray_dir * depth;
}

// --- Reprojection ---

fn reproject(world_pos: vec3f) -> vec2f {
  let clip = matrices.prev_view_proj * vec4f(world_pos, 1.0);
  let ndc = clip.xy / clip.w;
  return vec2f(
    (ndc.x * 0.5 + 0.5) * params.screen_width,
    (0.5 - ndc.y * 0.5) * params.screen_height
  );
}

// Compute expected depth (view-space distance) at world position in previous frame
fn compute_expected_depth(world_pos: vec3f) -> f32 {
  let clip = matrices.prev_view_proj * vec4f(world_pos, 1.0);
  return clip.w;
}

// --- Neighbourhood statistics in YCoCg ---

fn get_neighbourhood_stats(center: vec2i) -> array<vec3f, 2> {
  // Returns [mean, stddev] in YCoCg space
  var sum = vec3f(0.0);
  var sum_sq = vec3f(0.0);

  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let col = textureLoad(current_color, center + vec2i(dx, dy), 0).rgb;
      let ycocg = rgb_to_ycocg(col);
      sum += ycocg;
      sum_sq += ycocg * ycocg;
    }
  }

  let mean = sum / 9.0;
  let variance = max(sum_sq / 9.0 - mean * mean, vec3f(0.0));
  let stddev = sqrt(variance);
  return array<vec3f, 2>(mean, stddev);
}

// --- Bilinear history sampling ---

fn sample_history_bilinear(pos: vec2f) -> vec3f {
  let dims = vec2f(params.screen_width, params.screen_height);
  let pos_clamped = clamp(pos, vec2f(0.5), dims - vec2f(0.5));

  let p0 = vec2i(floor(pos_clamped - 0.5));
  let f = fract(pos_clamped - 0.5);

  let c00 = textureLoad(history_color, clamp(p0, vec2i(0), vec2i(dims) - 1), 0).rgb;
  let c10 = textureLoad(history_color, clamp(p0 + vec2i(1, 0), vec2i(0), vec2i(dims) - 1), 0).rgb;
  let c01 = textureLoad(history_color, clamp(p0 + vec2i(0, 1), vec2i(0), vec2i(dims) - 1), 0).rgb;
  let c11 = textureLoad(history_color, clamp(p0 + vec2i(1, 1), vec2i(0), vec2i(dims) - 1), 0).rgb;

  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}

fn sample_history_depth_bilinear(pos: vec2f) -> f32 {
  let dims = vec2f(params.screen_width, params.screen_height);
  let pos_clamped = clamp(pos, vec2f(0.5), dims - vec2f(0.5));

  let p0 = vec2i(floor(pos_clamped - 0.5));
  let f = fract(pos_clamped - 0.5);

  let d00 = textureLoad(history_depth, clamp(p0, vec2i(0), vec2i(dims) - 1), 0).r;
  let d10 = textureLoad(history_depth, clamp(p0 + vec2i(1, 0), vec2i(0), vec2i(dims) - 1), 0).r;
  let d01 = textureLoad(history_depth, clamp(p0 + vec2i(0, 1), vec2i(0), vec2i(dims) - 1), 0).r;
  let d11 = textureLoad(history_depth, clamp(p0 + vec2i(1, 1), vec2i(0), vec2i(dims) - 1), 0).r;

  return mix(mix(d00, d10, f.x), mix(d01, d11, f.x), f.y);
}

// --- Main ---

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3u) {
  let dims = textureDimensions(current_color);

  if (global_id.x >= dims.x || global_id.y >= dims.y) {
    return;
  }

  let pixel_coord = vec2i(global_id.xy);
  let pixel = vec2f(global_id.xy) + 0.5;

  // Load current frame data
  let current_data = textureLoad(current_color, pixel_coord, 0);
  let current_col = current_data.rgb;
  let current_variance = current_data.a;
  let depth = textureLoad(current_depth, pixel_coord, 0).r;

  // No hit \u2014 pass through
  if (depth > 1e20) {
    textureStore(output, pixel_coord, vec4f(current_col, current_variance));
    return;
  }

  var valid_history = false;
  var history_col = vec3f(0.0);

  if (params.static_frame_count > 0u) {
    // --- Static camera: direct pixel lookup, no reprojection needed ---
    history_col = textureLoad(history_color, pixel_coord, 0).rgb;
    let prev_depth = textureLoad(history_depth, pixel_coord, 0).r;
    let depth_diff = abs(prev_depth - depth) / max(depth, 0.001);
    valid_history = depth_diff < params.depth_threshold;
  } else {
    // --- Moving camera: reconstruct and reproject ---
    let world_pos = reconstruct_world_pos(pixel, depth);
    let prev_pixel = reproject(world_pos);

    let on_screen = prev_pixel.x >= 0.0 && prev_pixel.x < params.screen_width &&
                    prev_pixel.y >= 0.0 && prev_pixel.y < params.screen_height;

    if (on_screen) {
      history_col = sample_history_bilinear(prev_pixel);

      // Use expected depth in previous frame's space for proper comparison
      let expected_depth = compute_expected_depth(world_pos);
      let prev_depth = sample_history_depth_bilinear(prev_pixel);
      let depth_diff = abs(prev_depth - expected_depth) / max(expected_depth, 0.001);
      valid_history = depth_diff < params.depth_threshold;

      // Velocity rejection: large reprojection distance = less trustworthy
      let velocity = length(prev_pixel - pixel);
      if (velocity > 50.0) {
        valid_history = false;
      }
    }
  }

  // --- Compute blend factor (per-pixel confidence) ---
  var blend: f32;
  if (!valid_history) {
    // No usable history \u2014 use current frame only
    blend = 1.0;
  } else if (params.static_frame_count > 0u) {
    // Static camera \u2014 check if this pixel's content has changed
    // (dynamic objects, moving shadows, animated lights)
    let lum_current = dot(current_col, vec3f(0.299, 0.587, 0.114));
    let lum_history = dot(history_col, vec3f(0.299, 0.587, 0.114));
    let lum_diff = abs(lum_current - lum_history) / max(lum_history, 0.01);

    if (lum_diff > 0.3) {
      // Significant change \u2014 content changed, not just noise
      blend = 0.15;
    } else {
      // Pixel is stable \u2014 full 1/N Monte Carlo accumulation
      let accumulated = f32(params.static_frame_count + 1u);
      blend = 1.0 / (accumulated + 1.0);
    }
  } else {
    // Camera is moving \u2014 conservative fixed blend
    blend = params.moving_blend_factor;
  }

  // --- Neighbourhood clamp in YCoCg to reduce ghosting ---
  if (valid_history && params.static_frame_count == 0u) {
    let stats = get_neighbourhood_stats(pixel_coord);
    let mean_ycocg = stats[0];
    let stddev_ycocg = stats[1];
    let sigma_scale = 1.25;

    let history_ycocg = rgb_to_ycocg(history_col);
    let clamped_ycocg = clamp(
      history_ycocg,
      mean_ycocg - stddev_ycocg * sigma_scale,
      mean_ycocg + stddev_ycocg * sigma_scale
    );
    history_col = ycocg_to_rgb(clamped_ycocg);
  }

  let result = mix(history_col, current_col, blend);

  // Pass through variance for denoise stage
  textureStore(output, pixel_coord, vec4f(result, current_variance));
}
`;function D(s){let t=new Float32Array(s.length*12);for(let r=0;r<s.length;r++){let n=s[r],a=r*12;t[a+0]=n.v0.x,t[a+1]=n.v0.y,t[a+2]=n.v0.z,t[a+3]=0,t[a+4]=n.v1.x,t[a+5]=n.v1.y,t[a+6]=n.v1.z,t[a+7]=0,t[a+8]=n.v2.x,t[a+9]=n.v2.y,t[a+10]=n.v2.z,t[a+11]=0}return t}function k(s){let t=new ArrayBuffer(s.length*12*4),r=new Float32Array(t),n=new Uint32Array(t),a=new Int32Array(t);for(let i=0;i<s.length;i++){let l=s[i],o=i*12;r[o+0]=l.normal.x,r[o+1]=l.normal.y,r[o+2]=l.normal.z,n[o+3]=l.materialIndex,r[o+4]=l.uv0.u,r[o+5]=l.uv0.v,r[o+6]=l.uv1.u,r[o+7]=l.uv1.v,r[o+8]=l.uv2.u,r[o+9]=l.uv2.v,a[o+10]=l.textureIndex,r[o+11]=0}return r}function ae(s){let t=new ArrayBuffer(s.length*8*4),r=new Float32Array(t),n=new Uint32Array(t);for(let a=0;a<s.length;a++){let i=s[a],l=a*8;r[l+0]=i.albedo.x,r[l+1]=i.albedo.y,r[l+2]=i.albedo.z,r[l+3]=i.roughness,r[l+4]=i.emissive.x,r[l+5]=i.emissive.y,r[l+6]=i.emissive.z,n[l+7]=i.materialType}return r}function L(){return{minX:1/0,minY:1/0,minZ:1/0,maxX:-1/0,maxY:-1/0,maxZ:-1/0}}function O(s,e){return{minX:Math.min(s.minX,e.minX),minY:Math.min(s.minY,e.minY),minZ:Math.min(s.minZ,e.minZ),maxX:Math.max(s.maxX,e.maxX),maxY:Math.max(s.maxY,e.maxY),maxZ:Math.max(s.maxZ,e.maxZ)}}function H(s){let e=s.maxX-s.minX,t=s.maxY-s.minY,r=s.maxZ-s.minZ;return 2*(e*t+t*r+r*e)}function ne(s){return{x:(s.minX+s.maxX)*.5,y:(s.minY+s.maxY)*.5,z:(s.minZ+s.maxZ)*.5}}var ge=4,me=1,K=2,M=12;function xe(s){let e=L();return e.minX=Math.min(s.v0.x,s.v1.x,s.v2.x),e.minY=Math.min(s.v0.y,s.v1.y,s.v2.y),e.minZ=Math.min(s.v0.z,s.v1.z,s.v2.z),e.maxX=Math.max(s.v0.x,s.v1.x,s.v2.x),e.maxY=Math.max(s.v0.y,s.v1.y,s.v2.y),e.maxZ=Math.max(s.v0.z,s.v1.z,s.v2.z),e}var F=class{nodes=[];triangleInfos=[];orderedTriangles=[];build(e){if(e.length===0)return{nodes:[],orderedTriangles:[]};this.nodes=[],this.orderedTriangles=[],this.triangleInfos=e.map((l,o)=>{let u=xe(l);return{index:o,bounds:u,centroid:ne(u)}}),this.buildRecursive(e,0,e.length);let t=0,r=0,n=0,a=0,i=(l,o)=>{let u=this.nodes[l];u.triangleCount>0?(t=Math.max(t,o),r++,n=Math.max(n,u.triangleCount),a+=u.triangleCount):(i(u.leftChild,o+1),i(u.rightChild,o+1))};return this.nodes.length>0&&i(0,0),console.log(`BVH: ${this.nodes.length} nodes, depth=${t}, ${r} leaves, avg ${(a/r).toFixed(1)} tris/leaf, max ${n} tris/leaf`),{nodes:this.nodes,orderedTriangles:this.orderedTriangles}}buildRecursive(e,t,r){let n=this.nodes.length,a={bounds:L(),leftChild:-1,rightChild:-1,firstTriangle:0,triangleCount:0};this.nodes.push(a);for(let c=t;c<r;c++)a.bounds=O(a.bounds,this.triangleInfos[c].bounds);let i=r-t;if(i<=ge){a.firstTriangle=this.orderedTriangles.length,a.triangleCount=i;for(let c=t;c<r;c++)this.orderedTriangles.push(e[this.triangleInfos[c].index]);return n}let l=L();for(let c=t;c<r;c++){let f=this.triangleInfos[c].centroid;l.minX=Math.min(l.minX,f.x),l.minY=Math.min(l.minY,f.y),l.minZ=Math.min(l.minZ,f.z),l.maxX=Math.max(l.maxX,f.x),l.maxY=Math.max(l.maxY,f.y),l.maxZ=Math.max(l.maxZ,f.z)}let o=this.findBestSplit(t,r,a.bounds,l);if(o.axis===-1||o.cost>=i*K){a.firstTriangle=this.orderedTriangles.length,a.triangleCount=i;for(let c=t;c<r;c++)this.orderedTriangles.push(e[this.triangleInfos[c].index]);return n}let u=this.partition(t,r,o.axis,o.splitPos);if(u===t||u===r){let c=o.axis,f=this.triangleInfos.slice(t,r),h=["x","y","z"][c];f.sort((p,_)=>p.centroid[h]-_.centroid[h]);for(let p=0;p<f.length;p++)this.triangleInfos[t+p]=f[p];let d=t+Math.floor(i/2);a.leftChild=this.buildRecursive(e,t,d),a.rightChild=this.buildRecursive(e,d,r)}else a.leftChild=this.buildRecursive(e,t,u),a.rightChild=this.buildRecursive(e,u,r);return n}findBestSplit(e,t,r,n){let a=-1,i=0,l=1/0,o=H(r);if(o<=0)return{axis:-1,splitPos:0,cost:1/0};for(let u=0;u<3;u++){let c=["x","y","z"][u],f=["minX","minY","minZ"][u],h=["maxX","maxY","maxZ"][u],d=n[f],p=n[h];if(p-d<1e-6)continue;let _=[];for(let g=0;g<M;g++)_.push({count:0,bounds:L()});let v=M/(p-d);for(let g=e;g<t;g++){let A=this.triangleInfos[g].centroid[c],P=Math.floor((A-d)*v);P=Math.min(P,M-1),_[P].count++,_[P].bounds=O(_[P].bounds,this.triangleInfos[g].bounds)}let y=new Array(M-1),w=new Array(M-1),T=new Array(M-1),x=new Array(M-1),m=L(),b=0;for(let g=0;g<M-1;g++)m=O(m,_[g].bounds),b+=_[g].count,w[g]={...m},y[g]=b;m=L(),b=0;for(let g=M-1;g>0;g--)m=O(m,_[g].bounds),b+=_[g].count,x[g-1]={...m},T[g-1]=b;for(let g=0;g<M-1;g++){if(y[g]===0||T[g]===0)continue;let A=H(w[g]),P=H(x[g]),C=me+A/o*y[g]*K+P/o*T[g]*K;C<l&&(l=C,a=u,i=d+(g+1)*(p-d)/M)}}return{axis:a,splitPos:i,cost:l}}partition(e,t,r,n){let a=["x","y","z"][r],i=e,l=t-1;for(;i<=l;){for(;i<=l&&this.triangleInfos[i].centroid[a]<n;)i++;for(;i<=l&&this.triangleInfos[l].centroid[a]>=n;)l--;if(i<l){let o=this.triangleInfos[i];this.triangleInfos[i]=this.triangleInfos[l],this.triangleInfos[l]=o,i++,l--}}return i}},ve=2147483648;function Q(s){return s.map(e=>e.triangleCount>0?{minX:e.bounds.minX,minY:e.bounds.minY,minZ:e.bounds.minZ,leftChildOrFirstTriangle:e.firstTriangle,maxX:e.bounds.maxX,maxY:e.bounds.maxY,maxZ:e.bounds.maxZ,rightChildOrTriangleCount:e.triangleCount|ve}:{minX:e.bounds.minX,minY:e.bounds.minY,minZ:e.bounds.minZ,leftChildOrFirstTriangle:e.leftChild,maxX:e.bounds.maxX,maxY:e.bounds.maxY,maxZ:e.bounds.maxZ,rightChildOrTriangleCount:e.rightChild})}function J(s){let e=new ArrayBuffer(s.length*8*4),t=new Float32Array(e),r=new Uint32Array(e);for(let n=0;n<s.length;n++){let a=s[n],i=n*8;t[i+0]=a.minX,t[i+1]=a.minY,t[i+2]=a.minZ,r[i+3]=a.leftChildOrFirstTriangle,t[i+4]=a.maxX,t[i+5]=a.maxY,t[i+6]=a.maxZ,r[i+7]=a.rightChildOrTriangleCount}return e}var N=class s{device;context;format;canvasWidth;canvasHeight;renderWidth;renderHeight;camera;triangles;materials;textureAtlas;walkablePositions;resolutionScale=1;static MAX_DENOISE_PASSES=5;frameCount=0;nodeCount=0;triangleCount=0;computePipeline;temporalPipeline;denoisePipeline;renderPipeline;outputTexture;temporalOutputTexture;denoisedTexture;normalTexture;depthTexture;historyColorTexture;historyDepthTexture;computeBindGroup;temporalBindGroup;denoiseBindGroups;renderBindGroup;cameraBuffer;triangleBuffer;triAttribsBuffer;lightsBuffer;materialBuffer;bvhBuffer;sceneInfoBuffer;temporalParamsBuffer;cameraMatricesBuffer;sampler;denoiseParamsBuffers=[];pingPongTexture;atlasTexture;atlasEntriesBuffer;atlasSampler;atlasWidth=1;atlasHeight=1;prevCamera=null;staticFrameCount=0;denoisePasses=1;denoiseMode="atrous";temporalFrames=1;samplesPerPixel=4;maxBounces=3;debugMode=0;debugDepth=3;debugOpacity=1;debugWindow=0;playerLightColor={x:0,y:0,z:0};playerLightRadius=0;playerLightFalloff=.5;renderDistance=10;allTriangles=[];precomputedBVHs=new Map;currentTileKey="";dynamicTriangles=[];dynamicTriOffset=0;dynamicAABBMin={x:0,y:0,z:0};dynamicAABBMax={x:0,y:0,z:0};lightCount=0;constructor(e,t,r,n,a,i,l,o,u=null,c){this.device=e,this.context=t,this.format=r,this.canvasWidth=n,this.canvasHeight=a,this.renderWidth=Math.floor(n*this.resolutionScale),this.renderHeight=Math.floor(a*this.resolutionScale),this.camera=i,this.triangles=l,this.materials=o,this.textureAtlas=u,this.walkablePositions=c,console.log(`Render resolution: ${this.renderWidth}x${this.renderHeight} (${this.resolutionScale}x scale)`)}async initialize(){this.renderWidth=Math.floor(this.canvasWidth*this.resolutionScale),this.renderHeight=Math.floor(this.canvasHeight*this.resolutionScale);let e,t;if(this.allTriangles=this.triangles,this.walkablePositions&&this.walkablePositions.length>0){this.precomputeBVHsForPositions();let x=`${this.walkablePositions[0].x},${this.walkablePositions[0].z}`,m=this.precomputedBVHs.get(x);t=m.bvhData,e=this.triangles,this.nodeCount=m.nodeCount,this.triangleCount=m.triCount,this.currentTileKey=x}else{let m=new F().build(this.triangles);e=m.orderedTriangles;let b=Q(m.nodes);t=J(b),this.nodeCount=m.nodes.length,console.log(`BVH built: ${m.nodes.length} nodes for ${e.length} triangles`)}(!this.walkablePositions||this.walkablePositions.length===0)&&(this.triangleCount=e.length),this.outputTexture=this.device.createTexture({size:{width:this.renderWidth,height:this.renderHeight},format:"rgba16float",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC}),this.temporalOutputTexture=this.device.createTexture({size:{width:this.renderWidth,height:this.renderHeight},format:"rgba16float",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST}),this.historyColorTexture=this.device.createTexture({size:{width:this.renderWidth,height:this.renderHeight},format:"rgba16float",usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST}),this.historyDepthTexture=this.device.createTexture({size:{width:this.renderWidth,height:this.renderHeight},format:"r32float",usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST}),this.denoisedTexture=this.device.createTexture({size:{width:this.renderWidth,height:this.renderHeight},format:"rgba16float",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST}),this.normalTexture=this.device.createTexture({size:{width:this.renderWidth,height:this.renderHeight},format:"rgba16float",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING}),this.depthTexture=this.device.createTexture({size:{width:this.renderWidth,height:this.renderHeight},format:"r32float",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC}),this.pingPongTexture=this.device.createTexture({size:{width:this.renderWidth,height:this.renderHeight},format:"rgba16float",usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC}),this.cameraBuffer=this.device.createBuffer({size:96,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),this.updateCameraBuffer();let r=512,n=48,a=48,i=D(e).byteLength+r*n,l=k(e).byteLength+r*a,o=t.byteLength;if(this.precomputedBVHs.size>0)for(let x of this.precomputedBVHs.values())i=Math.max(i,x.triVertsData.byteLength+r*n),l=Math.max(l,x.triAttribsData.byteLength+r*a),o=Math.max(o,x.bvhData.byteLength);this.triangleBuffer=this.device.createBuffer({size:Math.max(i,32),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),this.triAttribsBuffer=this.device.createBuffer({size:Math.max(l,32),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});let u=8;if(this.precomputedBVHs.size>0){let x=this.precomputedBVHs.get(this.currentTileKey);this.device.queue.writeBuffer(this.triangleBuffer,0,x.triVertsData.buffer),this.device.queue.writeBuffer(this.triAttribsBuffer,0,x.triAttribsData.buffer),this.triangleCount=x.triCount,this.dynamicTriOffset=x.triCount,this.lightCount=x.lightCount;for(let m of this.precomputedBVHs.values())u=Math.max(u,m.lightData.byteLength)}else{let x=D(e),m=k(e);this.device.queue.writeBuffer(this.triangleBuffer,0,x.buffer),this.device.queue.writeBuffer(this.triAttribsBuffer,0,m.buffer),this.triangleCount=e.length,this.dynamicTriOffset=e.length}let c=this.precomputedBVHs.size>0?this.precomputedBVHs.get(this.currentTileKey).lightData:this.buildLightList(e);this.precomputedBVHs.size===0&&(this.lightCount=c.length/2,u=Math.max(c.byteLength,8)),this.lightsBuffer=this.device.createBuffer({size:Math.max(u,8),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),this.device.queue.writeBuffer(this.lightsBuffer,0,c.buffer),console.log(`Lights: ${this.lightCount} emissive triangles`);let f=ae(this.materials);if(this.materialBuffer=this.device.createBuffer({size:Math.max(f.byteLength,32),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),this.device.queue.writeBuffer(this.materialBuffer,0,f.buffer),console.log(`Materials: ${this.materials.length}`),this.bvhBuffer=this.device.createBuffer({size:Math.max(o,32),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),this.device.queue.writeBuffer(this.bvhBuffer,0,t),this.sceneInfoBuffer=this.device.createBuffer({size:112,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),this.textureAtlas&&this.textureAtlas.width>0){this.atlasWidth=this.textureAtlas.width,this.atlasHeight=this.textureAtlas.height,this.atlasTexture=this.device.createTexture({size:{width:this.atlasWidth,height:this.atlasHeight},format:"rgba8unorm-srgb",usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST}),this.device.queue.writeTexture({texture:this.atlasTexture},this.textureAtlas.image.buffer,{bytesPerRow:this.atlasWidth*4},{width:this.atlasWidth,height:this.atlasHeight});let x=Array.from(this.textureAtlas.entries.values()),m=new Float32Array(x.length*4);for(let b=0;b<x.length;b++){let g=x[b];m[b*4+0]=g.x,m[b*4+1]=g.y,m[b*4+2]=g.width,m[b*4+3]=g.height}this.atlasEntriesBuffer=this.device.createBuffer({size:Math.max(m.byteLength,16),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),this.device.queue.writeBuffer(this.atlasEntriesBuffer,0,m),console.log(`Atlas: ${this.atlasWidth}x${this.atlasHeight}, ${x.length} entries`)}else this.atlasTexture=this.device.createTexture({size:{width:1,height:1},format:"rgba8unorm-srgb",usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST}),this.device.queue.writeTexture({texture:this.atlasTexture},new Uint8Array([255,255,255,255]),{bytesPerRow:4},{width:1,height:1}),this.atlasEntriesBuffer=this.device.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});this.atlasSampler=this.device.createSampler({magFilter:"nearest",minFilter:"nearest",addressModeU:"repeat",addressModeV:"repeat"}),this.updateSceneInfoBuffer();let h=this.device.createShaderModule({code:te}),d=this.device.createBindGroupLayout({entries:[{binding:0,visibility:GPUShaderStage.COMPUTE,storageTexture:{access:"write-only",format:"rgba16float",viewDimension:"2d"}},{binding:1,visibility:GPUShaderStage.COMPUTE,buffer:{type:"uniform"}},{binding:2,visibility:GPUShaderStage.COMPUTE,buffer:{type:"read-only-storage"}},{binding:3,visibility:GPUShaderStage.COMPUTE,buffer:{type:"read-only-storage"}},{binding:4,visibility:GPUShaderStage.COMPUTE,buffer:{type:"read-only-storage"}},{binding:5,visibility:GPUShaderStage.COMPUTE,buffer:{type:"uniform"}},{binding:6,visibility:GPUShaderStage.COMPUTE,storageTexture:{access:"write-only",format:"rgba16float",viewDimension:"2d"}},{binding:7,visibility:GPUShaderStage.COMPUTE,storageTexture:{access:"write-only",format:"r32float",viewDimension:"2d"}},{binding:8,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:"float",viewDimension:"2d"}},{binding:9,visibility:GPUShaderStage.COMPUTE,sampler:{type:"filtering"}},{binding:10,visibility:GPUShaderStage.COMPUTE,buffer:{type:"read-only-storage"}},{binding:11,visibility:GPUShaderStage.COMPUTE,buffer:{type:"read-only-storage"}},{binding:12,visibility:GPUShaderStage.COMPUTE,buffer:{type:"read-only-storage"}}]});this.computePipeline=this.device.createComputePipeline({layout:this.device.createPipelineLayout({bindGroupLayouts:[d]}),compute:{module:h,entryPoint:"main"}}),this.computeBindGroup=this.device.createBindGroup({layout:d,entries:[{binding:0,resource:this.outputTexture.createView()},{binding:1,resource:{buffer:this.cameraBuffer}},{binding:2,resource:{buffer:this.triangleBuffer}},{binding:3,resource:{buffer:this.materialBuffer}},{binding:4,resource:{buffer:this.bvhBuffer}},{binding:5,resource:{buffer:this.sceneInfoBuffer}},{binding:6,resource:this.normalTexture.createView()},{binding:7,resource:this.depthTexture.createView()},{binding:8,resource:this.atlasTexture.createView()},{binding:9,resource:this.atlasSampler},{binding:10,resource:{buffer:this.atlasEntriesBuffer}},{binding:11,resource:{buffer:this.triAttribsBuffer}},{binding:12,resource:{buffer:this.lightsBuffer}}]}),this.temporalParamsBuffer=this.device.createBuffer({size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),this.cameraMatricesBuffer=this.device.createBuffer({size:128,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});let p=this.device.createShaderModule({code:ie}),_=this.device.createBindGroupLayout({entries:[{binding:0,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:"float",viewDimension:"2d"}},{binding:1,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:"unfilterable-float",viewDimension:"2d"}},{binding:2,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:"float",viewDimension:"2d"}},{binding:3,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:"float",viewDimension:"2d"}},{binding:4,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:"unfilterable-float",viewDimension:"2d"}},{binding:5,visibility:GPUShaderStage.COMPUTE,storageTexture:{access:"write-only",format:"rgba16float",viewDimension:"2d"}},{binding:6,visibility:GPUShaderStage.COMPUTE,buffer:{type:"uniform"}},{binding:7,visibility:GPUShaderStage.COMPUTE,buffer:{type:"uniform"}}]});this.temporalPipeline=this.device.createComputePipeline({layout:this.device.createPipelineLayout({bindGroupLayouts:[_]}),compute:{module:p,entryPoint:"main"}}),this.temporalBindGroup=this.device.createBindGroup({layout:_,entries:[{binding:0,resource:this.outputTexture.createView()},{binding:1,resource:this.depthTexture.createView()},{binding:2,resource:this.normalTexture.createView()},{binding:3,resource:this.historyColorTexture.createView()},{binding:4,resource:this.historyDepthTexture.createView()},{binding:5,resource:this.temporalOutputTexture.createView()},{binding:6,resource:{buffer:this.temporalParamsBuffer}},{binding:7,resource:{buffer:this.cameraMatricesBuffer}}]});let v=this.device.createShaderModule({code:re}),y=this.device.createBindGroupLayout({entries:[{binding:0,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:"float",viewDimension:"2d"}},{binding:1,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:"float",viewDimension:"2d"}},{binding:2,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:"unfilterable-float",viewDimension:"2d"}},{binding:3,visibility:GPUShaderStage.COMPUTE,storageTexture:{access:"write-only",format:"rgba16float",viewDimension:"2d"}},{binding:4,visibility:GPUShaderStage.COMPUTE,buffer:{type:"uniform"}}]});this.denoisePipeline=this.device.createComputePipeline({layout:this.device.createPipelineLayout({bindGroupLayouts:[y]}),compute:{module:v,entryPoint:"main"}}),this.denoiseParamsBuffers=[],this.denoiseBindGroups=[];for(let x=0;x<s.MAX_DENOISE_PASSES;x++){let m=this.device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),b=1<<x,g=new ArrayBuffer(16),A=new Uint32Array(g),P=new Float32Array(g);A[0]=b,P[1]=4,P[2]=128,A[3]=0,this.device.queue.writeBuffer(m,0,g),this.denoiseParamsBuffers.push(m)}for(let x=0;x<s.MAX_DENOISE_PASSES;x++){let m,b;x===0?(m=this.temporalOutputTexture,b=this.pingPongTexture):x%2===1?(m=this.pingPongTexture,b=this.denoisedTexture):(m=this.denoisedTexture,b=this.pingPongTexture),this.denoiseBindGroups.push(this.device.createBindGroup({layout:y,entries:[{binding:0,resource:m.createView()},{binding:1,resource:this.normalTexture.createView()},{binding:2,resource:this.depthTexture.createView()},{binding:3,resource:b.createView()},{binding:4,resource:{buffer:this.denoiseParamsBuffers[x]}}]}))}this.sampler=this.device.createSampler({magFilter:"linear",minFilter:"linear"});let w=this.device.createShaderModule({code:`
        @group(0) @binding(0) var outputTex: texture_2d<f32>;
        @group(0) @binding(1) var outputSampler: sampler;

        struct VertexOutput {
          @builtin(position) position: vec4f,
          @location(0) uv: vec2f,
        }

        @vertex
        fn vs(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
          var positions = array<vec2f, 3>(
            vec2f(-1.0, -1.0),
            vec2f(3.0, -1.0),
            vec2f(-1.0, 3.0)
          );
          var uvs = array<vec2f, 3>(
            vec2f(0.0, 1.0),
            vec2f(2.0, 1.0),
            vec2f(0.0, -1.0)
          );

          var output: VertexOutput;
          output.position = vec4f(positions[vertexIndex], 0.0, 1.0);
          output.uv = uvs[vertexIndex];
          return output;
        }

        @fragment
        fn fs(@location(0) uv: vec2f) -> @location(0) vec4f {
          var color = textureSample(outputTex, outputSampler, uv).rgb;
          // Exposure adjustment
          color *= 1.5;
          // Simple tone mapping (Reinhard) and gamma correction
          let mapped = color / (color + vec3f(1.0));
          let gamma_corrected = pow(mapped, vec3f(1.0 / 2.2));
          return vec4f(gamma_corrected, 1.0);
        }
      `}),T=this.device.createBindGroupLayout({entries:[{binding:0,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:"float",viewDimension:"2d"}},{binding:1,visibility:GPUShaderStage.FRAGMENT,sampler:{type:"filtering"}}]});this.renderPipeline=this.device.createRenderPipeline({layout:this.device.createPipelineLayout({bindGroupLayouts:[T]}),vertex:{module:w,entryPoint:"vs"},fragment:{module:w,entryPoint:"fs",targets:[{format:this.format}]},primitive:{topology:"triangle-list"}}),this.renderBindGroup=this.device.createBindGroup({layout:T,entries:[{binding:0,resource:this.denoisedTexture.createView()},{binding:1,resource:this.sampler}]})}updateCameraBuffer(){let e=new Float32Array([this.camera.position.x,this.camera.position.y,this.camera.position.z,0,this.camera.direction.x,this.camera.direction.y,this.camera.direction.z,0,this.camera.up.x,this.camera.up.y,this.camera.up.z,0,this.renderWidth,this.renderHeight,this.camera.fov*(Math.PI/180),0]);this.device.queue.writeBuffer(this.cameraBuffer,0,e)}precomputeBVHsForPositions(){let e=this.walkablePositions,t=this.renderDistance,r=t*t,n=0,a=0,i=performance.now();for(let o of e){let u=[];for(let T of this.allTriangles){let x=(T.v0.x-o.x)**2+(T.v0.z-o.z)**2,m=(T.v1.x-o.x)**2+(T.v1.z-o.z)**2,b=(T.v2.x-o.x)**2+(T.v2.z-o.z)**2;Math.min(x,m,b)<=r&&u.push(T)}let c=new F,{nodes:f,orderedTriangles:h}=c.build(u),d=Q(f),p=J(d),_=D(h),v=k(h),y=this.buildLightList(h),w=`${o.x},${o.z}`;this.precomputedBVHs.set(w,{bvhData:p,triVertsData:_,triAttribsData:v,lightData:y,nodeCount:f.length,triCount:h.length,lightCount:y.length/2}),n=Math.max(n,h.length),a=Math.max(a,f.length)}let l=(performance.now()-i).toFixed(0);console.log(`Precomputed ${e.length} BVHs in ${l}ms (max ${n} tris, ${a} nodes per tile)`)}swapBVHForTile(){if(this.precomputedBVHs.size===0)return;let e=this.camera.position.x,t=this.camera.position.z,r=this.currentTileKey,n=1/0;for(let i of this.walkablePositions){let l=i.x-e,o=i.z-t,u=l*l+o*o;u<n&&(n=u,r=`${i.x},${i.z}`)}if(r===this.currentTileKey)return;let a=this.precomputedBVHs.get(r);a&&(this.device.queue.writeBuffer(this.bvhBuffer,0,a.bvhData),this.device.queue.writeBuffer(this.triangleBuffer,0,a.triVertsData.buffer),this.device.queue.writeBuffer(this.triAttribsBuffer,0,a.triAttribsData.buffer),this.device.queue.writeBuffer(this.lightsBuffer,0,a.lightData.buffer),this.nodeCount=a.nodeCount,this.triangleCount=a.triCount,this.dynamicTriOffset=a.triCount,this.lightCount=a.lightCount,this.currentTileKey=r,this.dynamicTriangles.length>0&&this.setDynamicTriangles(this.dynamicTriangles))}buildLightList(e){let t=[];for(let i=0;i<e.length;i++){let l=this.materials[e[i].materialIndex];if(l.emissive.x>0||l.emissive.y>0||l.emissive.z>0){let o=e[i],u=o.v1.x-o.v0.x,c=o.v1.y-o.v0.y,f=o.v1.z-o.v0.z,h=o.v2.x-o.v0.x,d=o.v2.y-o.v0.y,p=o.v2.z-o.v0.z,_=c*p-f*d,v=f*h-u*p,y=u*d-c*h,w=.5*Math.sqrt(_*_+v*v+y*y);w>0&&t.push({triIndex:i,area:w})}}let r=new ArrayBuffer(Math.max(t.length*8,8)),n=new Uint32Array(r),a=new Float32Array(r);for(let i=0;i<t.length;i++)n[i*2]=t[i].triIndex,a[i*2+1]=t[i].area;return a}updateSceneInfoBuffer(){let e=new ArrayBuffer(112),t=new Uint32Array(e),r=new Float32Array(e);t[0]=this.triangleCount,t[1]=this.nodeCount,t[2]=this.frameCount,t[3]=this.maxBounces,t[4]=this.samplesPerPixel,t[5]=this.atlasWidth,t[6]=this.atlasHeight,r[7]=this.playerLightFalloff,r[8]=this.playerLightColor.x,r[9]=this.playerLightColor.y,r[10]=this.playerLightColor.z,r[11]=this.playerLightRadius,t[12]=this.dynamicTriOffset,t[13]=this.dynamicTriangles.length,t[14]=this.lightCount,t[15]=this.debugMode,r[16]=this.dynamicAABBMin.x,r[17]=this.dynamicAABBMin.y,r[18]=this.dynamicAABBMin.z,r[19]=this.debugOpacity,r[20]=this.dynamicAABBMax.x,r[21]=this.dynamicAABBMax.y,r[22]=this.dynamicAABBMax.z,t[23]=this.debugDepth,t[24]=this.debugWindow,t[25]=0,t[26]=0,t[27]=0,this.device.queue.writeBuffer(this.sceneInfoBuffer,0,e)}buildViewMatrix(e){let t=this.normalize3([e.direction.x,e.direction.y,e.direction.z]),r=this.normalize3(this.cross3(t,[e.up.x,e.up.y,e.up.z])),n=this.cross3(r,t);return new Float32Array([r[0],n[0],-t[0],0,r[1],n[1],-t[1],0,r[2],n[2],-t[2],0,-this.dot3(r,[e.position.x,e.position.y,e.position.z]),-this.dot3(n,[e.position.x,e.position.y,e.position.z]),this.dot3(t,[e.position.x,e.position.y,e.position.z]),1])}buildProjectionMatrix(e,t,r,n){let a=1/Math.tan(e/2),i=1/(r-n);return new Float32Array([a/t,0,0,0,0,a,0,0,0,0,(r+n)*i,-1,0,0,r*n*i*2,0])}multiplyMatrices(e,t){let r=new Float32Array(16);for(let n=0;n<4;n++)for(let a=0;a<4;a++)r[n*4+a]=e[n*4+0]*t[0+a]+e[n*4+1]*t[4+a]+e[n*4+2]*t[8+a]+e[n*4+3]*t[12+a];return r}invertMatrix(e){let t=new Float32Array(16);t[0]=e[5]*e[10]*e[15]-e[5]*e[11]*e[14]-e[9]*e[6]*e[15]+e[9]*e[7]*e[14]+e[13]*e[6]*e[11]-e[13]*e[7]*e[10],t[4]=-e[4]*e[10]*e[15]+e[4]*e[11]*e[14]+e[8]*e[6]*e[15]-e[8]*e[7]*e[14]-e[12]*e[6]*e[11]+e[12]*e[7]*e[10],t[8]=e[4]*e[9]*e[15]-e[4]*e[11]*e[13]-e[8]*e[5]*e[15]+e[8]*e[7]*e[13]+e[12]*e[5]*e[11]-e[12]*e[7]*e[9],t[12]=-e[4]*e[9]*e[14]+e[4]*e[10]*e[13]+e[8]*e[5]*e[14]-e[8]*e[6]*e[13]-e[12]*e[5]*e[10]+e[12]*e[6]*e[9],t[1]=-e[1]*e[10]*e[15]+e[1]*e[11]*e[14]+e[9]*e[2]*e[15]-e[9]*e[3]*e[14]-e[13]*e[2]*e[11]+e[13]*e[3]*e[10],t[5]=e[0]*e[10]*e[15]-e[0]*e[11]*e[14]-e[8]*e[2]*e[15]+e[8]*e[3]*e[14]+e[12]*e[2]*e[11]-e[12]*e[3]*e[10],t[9]=-e[0]*e[9]*e[15]+e[0]*e[11]*e[13]+e[8]*e[1]*e[15]-e[8]*e[3]*e[13]-e[12]*e[1]*e[11]+e[12]*e[3]*e[9],t[13]=e[0]*e[9]*e[14]-e[0]*e[10]*e[13]-e[8]*e[1]*e[14]+e[8]*e[2]*e[13]+e[12]*e[1]*e[10]-e[12]*e[2]*e[9],t[2]=e[1]*e[6]*e[15]-e[1]*e[7]*e[14]-e[5]*e[2]*e[15]+e[5]*e[3]*e[14]+e[13]*e[2]*e[7]-e[13]*e[3]*e[6],t[6]=-e[0]*e[6]*e[15]+e[0]*e[7]*e[14]+e[4]*e[2]*e[15]-e[4]*e[3]*e[14]-e[12]*e[2]*e[7]+e[12]*e[3]*e[6],t[10]=e[0]*e[5]*e[15]-e[0]*e[7]*e[13]-e[4]*e[1]*e[15]+e[4]*e[3]*e[13]+e[12]*e[1]*e[7]-e[12]*e[3]*e[5],t[14]=-e[0]*e[5]*e[14]+e[0]*e[6]*e[13]+e[4]*e[1]*e[14]-e[4]*e[2]*e[13]-e[12]*e[1]*e[6]+e[12]*e[2]*e[5],t[3]=-e[1]*e[6]*e[11]+e[1]*e[7]*e[10]+e[5]*e[2]*e[11]-e[5]*e[3]*e[10]-e[9]*e[2]*e[7]+e[9]*e[3]*e[6],t[7]=e[0]*e[6]*e[11]-e[0]*e[7]*e[10]-e[4]*e[2]*e[11]+e[4]*e[3]*e[10]+e[8]*e[2]*e[7]-e[8]*e[3]*e[6],t[11]=-e[0]*e[5]*e[11]+e[0]*e[7]*e[9]+e[4]*e[1]*e[11]-e[4]*e[3]*e[9]-e[8]*e[1]*e[7]+e[8]*e[3]*e[5],t[15]=e[0]*e[5]*e[10]-e[0]*e[6]*e[9]-e[4]*e[1]*e[10]+e[4]*e[2]*e[9]+e[8]*e[1]*e[6]-e[8]*e[2]*e[5];let r=e[0]*t[0]+e[1]*t[4]+e[2]*t[8]+e[3]*t[12];if(Math.abs(r)<1e-10)return new Float32Array(16);let n=1/r;for(let a=0;a<16;a++)t[a]*=n;return t}normalize3(e){let t=Math.sqrt(e[0]*e[0]+e[1]*e[1]+e[2]*e[2]);return t>0?[e[0]/t,e[1]/t,e[2]/t]:[0,0,0]}cross3(e,t){return[e[1]*t[2]-e[2]*t[1],e[2]*t[0]-e[0]*t[2],e[0]*t[1]-e[1]*t[0]]}dot3(e,t){return e[0]*t[0]+e[1]*t[1]+e[2]*t[2]}buildViewProjMatrix(e){let t=this.buildViewMatrix(e),r=e.fov*(Math.PI/180),n=this.renderWidth/this.renderHeight,a=this.buildProjectionMatrix(r,n,.1,1e3);return this.multiplyMatrices(a,t)}setDynamicTriangles(e){if(this.dynamicTriangles=e,e.length>0){let t=D(e),r=k(e);this.device.queue.writeBuffer(this.triangleBuffer,this.dynamicTriOffset*12*4,t.buffer),this.device.queue.writeBuffer(this.triAttribsBuffer,this.dynamicTriOffset*12*4,r.buffer);let n=1/0,a=1/0,i=1/0,l=-1/0,o=-1/0,u=-1/0;for(let c of e)for(let f of[c.v0,c.v1,c.v2])n=Math.min(n,f.x),a=Math.min(a,f.y),i=Math.min(i,f.z),l=Math.max(l,f.x),o=Math.max(o,f.y),u=Math.max(u,f.z);this.dynamicAABBMin={x:n,y:a,z:i},this.dynamicAABBMax={x:l,y:o,z:u}}else this.dynamicAABBMin={x:0,y:0,z:0},this.dynamicAABBMax={x:0,y:0,z:0}}updateCamera(e){if(this.prevCamera!==null){let t=Math.abs(e.position.x-this.prevCamera.position.x)>1e-4||Math.abs(e.position.y-this.prevCamera.position.y)>1e-4||Math.abs(e.position.z-this.prevCamera.position.z)>1e-4,r=Math.abs(e.direction.x-this.prevCamera.direction.x)>1e-4||Math.abs(e.direction.y-this.prevCamera.direction.y)>1e-4||Math.abs(e.direction.z-this.prevCamera.direction.z)>1e-4;t||r?this.staticFrameCount=0:this.staticFrameCount++}this.prevCamera={position:{...this.camera.position},direction:{...this.camera.direction},up:{...this.camera.up},fov:this.camera.fov},this.camera=e,this.updateCameraBuffer()}render(){this.precomputedBVHs.size>0&&this.swapBVHForTile(),this.updateSceneInfoBuffer(),this.frameCount++;let e=new ArrayBuffer(32),t=new Float32Array(e),r=new Uint32Array(e);t[0]=this.renderWidth,t[1]=this.renderHeight,t[2]=.05,t[3]=.1,r[4]=this.staticFrameCount,this.device.queue.writeBuffer(this.temporalParamsBuffer,0,e);let n=this.buildViewProjMatrix(this.camera),a=this.invertMatrix(n),i=this.prevCamera?this.buildViewProjMatrix(this.prevCamera):n,l=new Float32Array(32);l.set(a,0),l.set(i,16),this.device.queue.writeBuffer(this.cameraMatricesBuffer,0,l);let o=this.device.createCommandEncoder(),u=8,c=Math.ceil(this.renderWidth/u),f=Math.ceil(this.renderHeight/u),h=o.beginComputePass();if(h.setPipeline(this.computePipeline),h.setBindGroup(0,this.computeBindGroup),h.dispatchWorkgroups(c,f),h.end(),this.temporalFrames>0){let y=o.beginComputePass();y.setPipeline(this.temporalPipeline),y.setBindGroup(0,this.temporalBindGroup),y.dispatchWorkgroups(c,f),y.end(),o.copyTextureToTexture({texture:this.temporalOutputTexture},{texture:this.historyColorTexture},{width:this.renderWidth,height:this.renderHeight}),o.copyTextureToTexture({texture:this.depthTexture},{texture:this.historyDepthTexture},{width:this.renderWidth,height:this.renderHeight})}let d=this.temporalFrames>0?this.temporalOutputTexture:this.outputTexture,p=this.denoisePasses;if(p>0){let w={atrous:0,median:1,adaptive:2}[this.denoiseMode],T=this.denoiseMode==="atrous"?1:1.5;for(let x=0;x<p;x++){let m=new ArrayBuffer(16),b=new Uint32Array(m),g=new Float32Array(m);b[0]=1<<x,g[1]=T,g[2]=128,b[3]=w,this.device.queue.writeBuffer(this.denoiseParamsBuffers[x],0,m)}this.temporalFrames>0||o.copyTextureToTexture({texture:this.outputTexture},{texture:this.temporalOutputTexture},{width:this.renderWidth,height:this.renderHeight});for(let x=0;x<p;x++){let m=o.beginComputePass();m.setPipeline(this.denoisePipeline),m.setBindGroup(0,this.denoiseBindGroups[x]),m.dispatchWorkgroups(c,f),m.end()}p%2===1&&o.copyTextureToTexture({texture:this.pingPongTexture},{texture:this.denoisedTexture},{width:this.renderWidth,height:this.renderHeight})}else o.copyTextureToTexture({texture:d},{texture:this.denoisedTexture},{width:this.renderWidth,height:this.renderHeight});let _=this.context.getCurrentTexture().createView(),v=o.beginRenderPass({colorAttachments:[{view:_,loadOp:"clear",storeOp:"store",clearValue:{r:0,g:0,b:0,a:1}}]});v.setPipeline(this.renderPipeline),v.setBindGroup(0,this.renderBindGroup),v.draw(3),v.end(),this.device.queue.submit([o.finish()]),this.prevCamera={position:{...this.camera.position},direction:{...this.camera.direction},up:{...this.camera.up},fov:this.camera.fov}}};var Y=class{wad;palette=null;patchNames=[];patches=new Map;textureDefs=new Map;flats=new Map;composedTextures=new Map;constructor(e){this.wad=e}extractAll(e){console.log("Extracting textures from WAD..."),this.extractPalette(),this.extractPatchNames(),this.extractPatches(),this.extractTextureDefs(),this.extractFlats();for(let t of this.textureDefs.keys())e.has(t)||this.textureDefs.delete(t);for(let t of this.flats.keys())e.has(t)||this.flats.delete(t);this.composeTextures(),console.log(`Extracted: ${this.patchNames.length} patch names, ${this.patches.size} patches, ${this.textureDefs.size} texture defs, ${this.flats.size} flats`)}extractPalette(){let e=this.wad.getLumpByName("PLAYPAL");if(!e){console.warn("PLAYPAL not found");return}let t=this.wad.getLumpData(e);this.palette=new Uint8Array(768);for(let r=0;r<768;r++)this.palette[r]=t.getUint8(r);console.log("Extracted palette")}extractPatchNames(){let e=this.wad.getLumpByName("PNAMES");if(!e){console.warn("PNAMES not found");return}let t=this.wad.getLumpData(e),r=t.getInt32(0,!0);for(let n=0;n<r;n++){let a="";for(let i=0;i<8;i++){let l=t.getUint8(4+n*8+i);if(l===0)break;a+=String.fromCharCode(l)}this.patchNames.push(a.toUpperCase())}console.log(`Extracted ${this.patchNames.length} patch names`)}extractPatches(){if(!this.palette)return;let e=this.wad.getDirectory();for(let r of this.patchNames){if(this.patches.has(r))continue;let n=this.wad.getLumpByName(r);if(n&&n.size>0){let a=this.parsePatch(n,r);a&&this.patches.set(r,a)}}let t=!1;for(let r=0;r<e.length;r++){let n=e[r],a=n.name.toUpperCase();if(a==="P_START"||a==="P1_START"||a==="P2_START"||a==="PP_START"){t=!0;continue}if(a==="P_END"||a==="P1_END"||a==="P2_END"||a==="PP_END"){t=!1;continue}if(t&&n.size>0&&!this.patches.has(a)){let i=this.parsePatch(n,a);i&&this.patches.set(a,i)}}console.log(`Extracted ${this.patches.size} patches`)}parsePatch(e,t){if(!this.palette)return null;try{let r=this.wad.getLumpData(e),n=r.getUint16(0,!0),a=r.getUint16(2,!0),i=r.getInt16(4,!0),l=r.getInt16(6,!0);if(n===0||a===0||n>4096||a>4096)return null;let o=new Uint8Array(n*a*4);o.fill(0);let u=[];for(let c=0;c<n;c++)u.push(r.getUint32(8+c*4,!0));for(let c=0;c<n;c++){let f=u[c];if(!(f>=e.size))for(;;){let h=r.getUint8(f);if(h===255)break;let d=r.getUint8(f+1);f+=3;for(let p=0;p<d;p++){let _=h+p;if(_>=a)break;let v=r.getUint8(f+p),y=(_*n+c)*4;o[y]=this.palette[v*3],o[y+1]=this.palette[v*3+1],o[y+2]=this.palette[v*3+2],o[y+3]=255}f+=d+1}}return{name:t,width:n,height:a,leftOffset:i,topOffset:l,pixels:o}}catch{return null}}extractTextureDefs(){for(let e of["TEXTURE1","TEXTURE2"]){let t=this.wad.getLumpByName(e);if(!t)continue;let r=this.wad.getLumpData(t),n=r.getInt32(0,!0),a=[];for(let i=0;i<n;i++)a.push(r.getInt32(4+i*4,!0));for(let i of a){let l="";for(let h=0;h<8;h++){let d=r.getUint8(i+h);if(d===0)break;l+=String.fromCharCode(d)}l=l.toUpperCase();let o=r.getUint16(i+12,!0),u=r.getUint16(i+14,!0),c=r.getUint16(i+20,!0),f=[];for(let h=0;h<c;h++){let d=i+22+h*10;f.push({originX:r.getInt16(d,!0),originY:r.getInt16(d+2,!0),patchIndex:r.getUint16(d+4,!0)})}this.textureDefs.set(l,{name:l,width:o,height:u,patches:f})}}console.log(`Extracted ${this.textureDefs.size} texture definitions`)}extractFlats(){if(!this.palette)return;let e=this.wad.getDirectory(),t=!1;for(let r=0;r<e.length;r++){let n=e[r],a=n.name.toUpperCase();if(a==="F_START"){t=!0;continue}if(a==="F_END"){t=!1;continue}if(t&&n.size===4096){let i=this.parseFlat(n,a);i&&this.flats.set(a,i)}}console.log(`Extracted ${this.flats.size} flats`)}parseFlat(e,t){if(!this.palette)return null;let r=this.wad.getLumpData(e),n=new Uint8Array(4096*4);for(let a=0;a<4096;a++){let i=r.getUint8(a);n[a*4]=this.palette[i*3],n[a*4+1]=this.palette[i*3+1],n[a*4+2]=this.palette[i*3+2],n[a*4+3]=255}return{name:t,pixels:n}}composeTextures(){for(let[e,t]of this.textureDefs){let r=new Uint8Array(t.width*t.height*4);for(let n=0;n<r.length;n+=4)r[n]=255,r[n+1]=0,r[n+2]=255,r[n+3]=0;for(let n of t.patches){if(n.patchIndex>=this.patchNames.length)continue;let a=this.patchNames[n.patchIndex],i=this.patches.get(a);if(i)for(let l=0;l<i.height;l++){let o=n.originY+l;if(!(o<0||o>=t.height))for(let u=0;u<i.width;u++){let c=n.originX+u;if(c<0||c>=t.width)continue;let f=(l*i.width+u)*4,h=(o*t.width+c)*4;i.pixels[f+3]>0&&(r[h]=i.pixels[f],r[h+1]=i.pixels[f+1],r[h+2]=i.pixels[f+2],r[h+3]=i.pixels[f+3])}}}this.composedTextures.set(e,r)}console.log(`Composed ${this.composedTextures.size} textures`)}buildAtlas(){let e=new Map,t=[];for(let[i,l]of this.textureDefs){let o=this.composedTextures.get(i);o&&t.push({name:i,width:l.width,height:l.height,pixels:o})}for(let[i,l]of this.flats)t.push({name:i,width:64,height:64,pixels:l.pixels});if(t.length===0)return{image:new Uint8Array(4),width:1,height:1,entries:e};t.sort((i,l)=>l.height-i.height);let r=1024,n=!1;for(;!n&&r<=8192;){e.clear();let i=0,l=0,o=0;n=!0;for(let u of t){if(o+u.width>r&&(i+=l,l=0,o=0),i+u.height>r){n=!1;break}e.set(u.name,{name:u.name,x:o,y:i,width:u.width,height:u.height}),o+=u.width,l=Math.max(l,u.height)}n||(r*=2)}n||console.error("Failed to pack all textures into atlas"),console.log(`Atlas size: ${r}x${r}, ${e.size} textures`);let a=new Uint8Array(r*r*4);for(let i=0;i<a.length;i+=4)a[i]=255,a[i+1]=0,a[i+2]=255,a[i+3]=255;for(let i of t){let l=e.get(i.name);if(l)for(let o=0;o<i.height;o++)for(let u=0;u<i.width;u++){let c=(o*i.width+u)*4,f=((l.y+o)*r+(l.x+u))*4;a[f]=i.pixels[c],a[f+1]=i.pixels[c+1],a[f+2]=i.pixels[c+2],a[f+3]=i.pixels[c+3]}}return{image:a,width:r,height:r,entries:e}}getTextureDimensions(e){let t=e.toUpperCase().replace(/\0/g,""),r=this.textureDefs.get(t);return r?{width:r.width,height:r.height}:this.flats.has(t)?{width:64,height:64}:null}hasTexture(e){let t=e.toUpperCase().replace(/\0/g,"");return this.textureDefs.has(t)||this.flats.has(t)}};var X=class{data;header;directory=[];constructor(e){this.data=new DataView(e),this.header=this.parseHeader(),this.parseDirectory()}parseHeader(){let e=this.readString(0,4),t=this.data.getInt32(4,!0),r=this.data.getInt32(8,!0);if(e!=="IWAD"&&e!=="PWAD")throw new Error(`Invalid WAD identification: ${e}`);return{identification:e,numLumps:t,directoryOffset:r}}parseDirectory(){let{numLumps:e,directoryOffset:t}=this.header;for(let r=0;r<e;r++){let n=t+r*16,a=this.data.getInt32(n,!0),i=this.data.getInt32(n+4,!0),l=this.readString(n+8,8).replace(/\0/g,"");this.directory.push({offset:a,size:i,name:l})}}readString(e,t){let r="";for(let n=0;n<t;n++){let a=this.data.getUint8(e+n);if(a===0)break;r+=String.fromCharCode(a)}return r}getLumpByName(e){return this.directory.find(t=>t.name===e)}getLumpIndex(e){return this.directory.findIndex(t=>t.name===e)}getLumpData(e){return new DataView(this.data.buffer,e.offset,e.size)}getDirectory(){return this.directory}getLevelNames(){let e=[];for(let t of this.directory)/^E\dM\d$/.test(t.name)&&e.push(t.name),/^MAP\d\d$/.test(t.name)&&e.push(t.name);return e}parseLevel(e){let t=this.getLumpIndex(e);if(t===-1)throw new Error(`Level ${e} not found`);let r=f=>{for(let h=t+1;h<this.directory.length&&h<t+12;h++)if(this.directory[h].name===f)return this.directory[h]},n=r("VERTEXES"),a=r("LINEDEFS"),i=r("SIDEDEFS"),l=r("SECTORS"),o=r("THINGS"),u=r("SSECTORS"),c=r("SEGS");if(!n||!a||!i||!l)throw new Error(`Missing required lumps for level ${e}`);return{name:e,vertices:this.parseVertices(n),linedefs:this.parseLinedefs(a),sidedefs:this.parseSidedefs(i),sectors:this.parseSectors(l),things:o?this.parseThings(o):[],subsectors:u?this.parseSubsectors(u):[],segs:c?this.parseSegs(c):[]}}parseVertices(e){let t=this.getLumpData(e),r=[],n=e.size/4;for(let a=0;a<n;a++){let i=t.getInt16(a*4,!0),l=t.getInt16(a*4+2,!0);r.push({x:i,y:l})}return r}parseLinedefs(e){let t=this.getLumpData(e),r=[],n=e.size/14;for(let a=0;a<n;a++){let i=a*14;r.push({startVertex:t.getUint16(i,!0),endVertex:t.getUint16(i+2,!0),flags:t.getUint16(i+4,!0),specialType:t.getUint16(i+6,!0),sectorTag:t.getUint16(i+8,!0),rightSidedef:t.getInt16(i+10,!0),leftSidedef:t.getInt16(i+12,!0)})}return r}parseSidedefs(e){let t=this.getLumpData(e),r=[],n=e.size/30;for(let a=0;a<n;a++){let i=a*30;r.push({xOffset:t.getInt16(i,!0),yOffset:t.getInt16(i+2,!0),upperTexture:this.readStringFromData(t,i+4,8),lowerTexture:this.readStringFromData(t,i+12,8),middleTexture:this.readStringFromData(t,i+20,8),sector:t.getUint16(i+28,!0)})}return r}parseSectors(e){let t=this.getLumpData(e),r=[],n=e.size/26;for(let a=0;a<n;a++){let i=a*26;r.push({floorHeight:t.getInt16(i,!0),ceilingHeight:t.getInt16(i+2,!0),floorTexture:this.readStringFromData(t,i+4,8),ceilingTexture:this.readStringFromData(t,i+12,8),lightLevel:t.getUint16(i+20,!0),specialType:t.getUint16(i+22,!0),tag:t.getUint16(i+24,!0)})}return r}parseThings(e){let t=this.getLumpData(e),r=[],n=e.size/10;for(let a=0;a<n;a++){let i=a*10;r.push({x:t.getInt16(i,!0),y:t.getInt16(i+2,!0),angle:t.getUint16(i+4,!0),type:t.getUint16(i+6,!0),flags:t.getUint16(i+8,!0)})}return r}parseSubsectors(e){let t=this.getLumpData(e),r=[],n=e.size/4;for(let a=0;a<n;a++){let i=a*4;r.push({segCount:t.getUint16(i,!0),firstSeg:t.getUint16(i+2,!0)})}return r}parseSegs(e){let t=this.getLumpData(e),r=[],n=e.size/12;for(let a=0;a<n;a++){let i=a*12;r.push({startVertex:t.getUint16(i,!0),endVertex:t.getUint16(i+2,!0),angle:t.getInt16(i+4,!0),linedef:t.getUint16(i+6,!0),direction:t.getUint16(i+8,!0),offset:t.getInt16(i+10,!0)})}return r}readStringFromData(e,t,r){let n="";for(let a=0;a<r;a++){let i=e.getUint8(t+a);if(i===0)break;n+=String.fromCharCode(i)}return n}};var G=1/64,z=3,se=4,be=["LITE","TLITE","BFALL","SFALL","FIREBLU","FIRELAV","FIREMAG","FIREWALA","FIREWALB","FIREWALL","NUKAGE","FWATER","LAVA","BLOOD","COMP","COMPSTA","SW1COMP","SW2COMP"];function Te(s){let e=s.toUpperCase().replace(/\0/g,"");for(let t of be)if(e.startsWith(t))return!0;return!1}function we(s){let e=s.toUpperCase();return e.includes("BLU")||e.includes("COMP")?{x:.3*z,y:.5*z,z:1*z}:e.includes("FIRE")||e.includes("LAV")||e.includes("RED")?{x:1*z,y:.4*z,z:.1*z}:e.includes("NUK")||e.includes("SLIME")||e.includes("SFALL")?{x:.2*z,y:1*z,z:.2*z}:e.includes("BLOOD")||e.includes("BFALL")?{x:.8*z,y:.1*z,z:.1*z}:{x:1*z,y:.95*z,z:.8*z}}function Pe(s){return .3+.7*(s/255)}var R=null,ee=[];function ue(s){R=s,s?ee=Array.from(s.entries.values()):ee=[]}function ce(s){if(!R)return-1;let e=s.toUpperCase().replace(/\0/g,"").replace(/-/g,"");if(!e||e==="-")return-1;let t=R.entries.get(e);return t?ee.indexOf(t):-1}function de(s){let e=[],t=[],r=new Map;function n(o,u,c=""){let f=Te(c),h=Pe(u),d=`${o}-${u}-${c}-${f}`;if(r.has(d))return r.get(d);let p=t.length;if(r.set(d,p),o==="sky")t.push({albedo:{x:.6,y:.7,z:.9},emissive:{x:1.5,y:2,z:3},roughness:1,materialType:2});else if(f){let _=we(c);t.push({albedo:{x:1,y:1,z:1},emissive:_,roughness:1,materialType:2})}else t.push({albedo:{x:h,y:h,z:h},emissive:{x:0,y:0,z:0},roughness:.85,materialType:0});return p}let a=(o,u)=>({x:o.x*G,y:u*G,z:o.y*G});function i(o,u,c,f,h,d,p="",_=0,v=0){let y=a(o,c),w=a(u,c),T=a(u,f),x=a(o,f),m=Math.sqrt((u.x-o.x)*(u.x-o.x)+(u.y-o.y)*(u.y-o.y)),b=f-c,g=64,A=64,P=ce(p);if(R&&p){let he=p.toUpperCase().replace(/\0/g,"").replace(/-/g,""),$=R.entries.get(he);$&&(g=$.width,A=$.height)}let C=_/g,S=(_+m)/g,B=v/A,U=(v+b)/A,E={u:C,v:U},W={u:S,v:U},j={u:S,v:B},Z={u:C,v:B},V=[];return d?(V.push(I(w,y,x,h,W,E,Z,P)),V.push(I(w,x,T,h,W,Z,j,P))):(V.push(I(y,w,T,h,E,W,j,P)),V.push(I(y,T,x,h,E,j,Z,P))),V}for(let o=0;o<s.linedefs.length;o++){let u=s.linedefs[o],c=s.vertices[u.startVertex],f=s.vertices[u.endVertex];if(u.rightSidedef!==-1){let h=s.sidedefs[u.rightSidedef],d=s.sectors[h.sector];if(u.flags&se){if(u.leftSidedef!==-1){let p=s.sidedefs[u.leftSidedef],_=s.sectors[p.sector];if(d.ceilingHeight>_.ceilingHeight){let v=n("wall",d.lightLevel,h.upperTexture);e.push(...i(c,f,_.ceilingHeight,d.ceilingHeight,v,!1,h.upperTexture,h.xOffset,h.yOffset))}if(d.floorHeight<_.floorHeight){let v=n("wall",d.lightLevel,h.lowerTexture);e.push(...i(c,f,d.floorHeight,_.floorHeight,v,!1,h.lowerTexture,h.xOffset,h.yOffset))}if(h.middleTexture&&h.middleTexture!=="-"){let v=n("wall",d.lightLevel,h.middleTexture),y=Math.min(d.ceilingHeight,_.ceilingHeight),w=Math.max(d.floorHeight,_.floorHeight);y>w&&e.push(...i(c,f,w,y,v,!1,h.middleTexture,h.xOffset,h.yOffset))}}}else{let p=n("wall",d.lightLevel,h.middleTexture);e.push(...i(c,f,d.floorHeight,d.ceilingHeight,p,!1,h.middleTexture,h.xOffset,h.yOffset))}}if(u.leftSidedef!==-1){let h=s.sidedefs[u.leftSidedef],d=s.sectors[h.sector];if(u.flags&se&&u.rightSidedef!==-1){let p=s.sidedefs[u.rightSidedef],_=s.sectors[p.sector];if(d.ceilingHeight>_.ceilingHeight){let v=n("wall",d.lightLevel,h.upperTexture);e.push(...i(c,f,_.ceilingHeight,d.ceilingHeight,v,!0,h.upperTexture,h.xOffset,h.yOffset))}if(d.floorHeight<_.floorHeight){let v=n("wall",d.lightLevel,h.lowerTexture);e.push(...i(c,f,d.floorHeight,_.floorHeight,v,!0,h.lowerTexture,h.xOffset,h.yOffset))}}}}let l=Ae(s);for(let o of l){let u=s.sectors[o.sectorIndex],c=u.ceilingTexture.toUpperCase().startsWith("F_SKY"),f=n("floor",u.lightLevel,u.floorTexture),h=c?n("sky",255,"SKY"):n("ceiling",u.lightLevel,u.ceilingTexture),d=le(o.vertices,u.floorHeight*G,!1,u.floorTexture);for(let _ of d)e.push({..._,materialIndex:f});let p=le(o.vertices,u.ceilingHeight*G,!0,c?"":u.ceilingTexture);for(let _ of p)e.push({..._,materialIndex:h})}return console.log(`Converted level ${s.name}: ${e.length} triangles, ${t.length} materials`),{triangles:e,materials:t}}function I(s,e,t,r,n,a,i,l){let o=oe(e,s),u=oe(t,s),c=Be(Se(o,u));return{v0:s,v1:e,v2:t,normal:c,materialIndex:r,uv0:n,uv1:a,uv2:i,textureIndex:l}}function oe(s,e){return{x:s.x-e.x,y:s.y-e.y,z:s.z-e.z}}function Se(s,e){return{x:s.y*e.z-s.z*e.y,y:s.z*e.x-s.x*e.z,z:s.x*e.y-s.y*e.x}}function Be(s){let e=Math.sqrt(s.x*s.x+s.y*s.y+s.z*s.z);return e===0?{x:0,y:1,z:0}:{x:s.x/e,y:s.y/e,z:s.z/e}}function Ae(s){let e=[],t=new Map;for(let r of s.linedefs){if(r.rightSidedef!==-1){let n=s.sidedefs[r.rightSidedef].sector;t.has(n)||t.set(n,[]),t.get(n).push({linedef:r,startVertex:r.startVertex,endVertex:r.endVertex})}if(r.leftSidedef!==-1){let n=s.sidedefs[r.leftSidedef].sector;t.has(n)||t.set(n,[]),t.get(n).push({linedef:r,startVertex:r.endVertex,endVertex:r.startVertex})}}for(let[r,n]of t){let a=new Set;for(;a.size<n.length;){let i=-1;for(let d=0;d<n.length;d++)if(!a.has(d)){i=d;break}if(i===-1)break;let l=[],o=i,u=n[o].startVertex,c=u,f=0,h=n.length+1;for(;f<h&&(f++,o!==-1);){if(a.has(o)){if(n[o].startVertex===c)break;o=-1;break}a.add(o);let d=n[o],p=s.vertices[d.startVertex];l.push({x:p.x*G,y:0,z:p.y*G}),u=d.endVertex,o=-1;for(let _=0;_<n.length;_++)if(!a.has(_)&&n[_].startVertex===u){o=_;break}if(u===c)break}l.length>=3&&e.push({sectorIndex:r,vertices:l})}}return e}function ze(s,e,t,r){return s*r-e*t}function Ue(s,e,t,r,n,a,i,l){let o=i-t,u=l-r,c=n-t,f=a-r,h=s-t,d=e-r,p=o*o+u*u,_=o*c+u*f,v=o*h+u*d,y=c*c+f*f,w=c*h+f*d,T=p*y-_*_;if(Math.abs(T)<1e-10)return!1;let x=1/T,m=(y*v-_*w)*x,b=(p*w-_*v)*x;return m>=-1e-6&&b>=-1e-6&&m+b<=1+1e-6}function le(s,e,t,r=""){if(s.length<3)return[];let n=[],a=ce(r),i=[];for(let d=0;d<s.length;d++)i.push(d);let l=[];for(let d=0;d<i.length;d++){let p=i[d],_=i[(d+1)%i.length],v=s[p].x-s[_].x,y=s[p].z-s[_].z;v*v+y*y>1e-10&&l.push(p)}if(l.length<3)return[];let o=0;for(let d=0;d<l.length;d++){let p=(d+1)%l.length;o+=s[l[d]].x*s[l[p]].z,o-=s[l[p]].x*s[l[d]].z}let u=o<0,c=[...l],f=0,h=c.length*c.length;for(;c.length>3&&f<h;){f++;let d=!1;for(let p=0;p<c.length;p++){let _=c.length,v=c[(p+_-1)%_],y=c[p],w=c[(p+1)%_],T=s[v].x,x=s[v].z,m=s[y].x,b=s[y].z,g=s[w].x,A=s[w].z,P=ze(m-T,b-x,g-m,A-b);if(!(u?P<=0:P>=0))continue;let S=!1;for(let B=0;B<c.length;B++){if(B===(p+_-1)%_||B===p||B===(p+1)%_)continue;let U=c[B];if(Ue(s[U].x,s[U].z,T,x,m,b,g,A)){S=!0;break}}if(!S){let B={x:s[v].x,y:e,z:s[v].z},U={x:s[y].x,y:e,z:s[y].z},E={x:s[w].x,y:e,z:s[w].z};t?n.push(I(B,E,U,0,{u:B.x,v:B.z},{u:E.x,v:E.z},{u:U.x,v:U.z},a)):n.push(I(B,U,E,0,{u:B.x,v:B.z},{u:U.x,v:U.z},{u:E.x,v:E.z},a)),c.splice(p,1),d=!0;break}}if(!d){let p=c[0],_=c[1],v=c[2],y={x:s[p].x,y:e,z:s[p].z},w={x:s[_].x,y:e,z:s[_].z},T={x:s[v].x,y:e,z:s[v].z};t?n.push(I(y,T,w,0,{u:y.x,v:y.z},{u:T.x,v:T.z},{u:w.x,v:w.z},a)):n.push(I(y,w,T,0,{u:y.x,v:y.z},{u:w.x,v:w.z},{u:T.x,v:T.z},a)),c.splice(1,1)}}if(c.length===3){let d={x:s[c[0]].x,y:e,z:s[c[0]].z},p={x:s[c[1]].x,y:e,z:s[c[1]].z},_={x:s[c[2]].x,y:e,z:s[c[2]].z};t?n.push(I(d,_,p,0,{u:d.x,v:d.z},{u:_.x,v:_.z},{u:p.x,v:p.z},a)):n.push(I(d,p,_,0,{u:d.x,v:d.z},{u:p.x,v:p.z},{u:_.x,v:_.z},a))}return n}function Ce(s,e){let t=s.materials.length;s.materials.push({albedo:{x:1,y:.9,z:.7},emissive:{x:9,y:5,z:2},roughness:1,materialType:2});let r={normal:{x:0,y:-1,z:0},materialIndex:t,textureIndex:-1,uv0:{u:0,v:0},uv1:{u:1,v:0},uv2:{u:1,v:1}};for(let{x:n,y:a,z:i}of e){let l={x:n-.13,y:a,z:i-.13},o={x:n+.13,y:a,z:i-.13},u={x:n+.13,y:a,z:i+.13},c={x:n-.13,y:a,z:i+.13};s.triangles.push({...r,v0:l,v1:o,v2:u},{...r,v0:l,v1:u,v2:c})}}function Me(s,e,t){if(!t){let h=s.getContext("webgpu");if(!h)throw Error("WebGPU canvas unavailable");let d=navigator.gpu.getPreferredCanvasFormat();return h.configure({device:e,format:d,alphaMode:"opaque"}),{context:h,format:d,present:()=>e.queue.onSubmittedWorkDone(),close:()=>h.unconfigure()}}let r=s.getContext("2d",{alpha:!1});if(!r)throw Error("Canvas presentation unavailable");let{width:n,height:a}=s,i=n*4,l=Math.ceil(i/256)*256,o="rgba8unorm",u=e.createTexture({size:{width:n,height:a},format:o,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC}),c=e.createBuffer({size:l*a,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),f=r.createImageData(n,a);return{context:{getCurrentTexture:()=>u},format:o,async present(){let h=e.createCommandEncoder();h.copyTextureToBuffer({texture:u},{buffer:c,bytesPerRow:l},{width:n,height:a}),e.queue.submit([h.finish()]),await c.mapAsync(GPUMapMode.READ);let d=new Uint8Array(c.getMappedRange());if(l===i)f.data.set(d);else for(let p=0;p<a;p++)f.data.set(d.subarray(p*l,p*l+i),p*i);c.unmap(),r.putImageData(f,0,0)},close(){c.destroy(),u.destroy()}}}async function ht(s,e,t,r,n,a){let i=await navigator.gpu?.requestAdapter({powerPreference:"high-performance"});if(!i)return null;let l=i.info?.isFallbackAdapter||/swiftshader|llvmpipe|software/i.test(i.info?.description||"");if(l&&!a)return null;let o=await i.requestDevice(),u=!0,c=!1;o.lost.then(()=>{c=!0,u&&r()});let f=/pascal|maxwell|kepler/i.test(i.info?.architecture||""),d=Math.min(l?384:f?640:1440,Math.max(320,Math.round((s.clientWidth||document.documentElement.clientWidth||960)*Math.min(devicePixelRatio,1.5))));s.width=d,s.height=Math.round(d*200/320);let p,_=()=>{u=!1,p?.close(),o.destroy()};try{o.pushErrorScope("validation");let v=Me(s,o,f);p=v;let y=new X(e),w=y.parseLevel("MAP01"),T=new Set(["SKY1"]);for(let S of w.sectors)T.add(S.floorTexture),T.add(S.ceilingTexture);for(let S of w.sidedefs)T.add(S.lowerTexture),T.add(S.middleTexture),T.add(S.upperTexture);let x=new Y(y);x.extractAll(T);let m=x.buildAtlas();ue(m);let b=de(w);for(let S of b.materials)S.emissive.z===3&&S.emissive.x===1.5&&(S.emissive={x:.19,y:.17,z:.3});Ce(b,n);let g=new N(o,v.context,v.format,s.width,s.height,t,b.triangles,b.materials,m);g.samplesPerPixel=1,g.maxBounces=2,g.temporalFrames=2,g.denoisePasses=1,g.playerLightColor={x:12,y:7,z:4},g.playerLightRadius=.15,g.playerLightFalloff=.65,await g.initialize(),g.render();let A=await o.popErrorScope();if(A)throw Error(A.message);if(await v.present(),c)throw Error("Path tracing device was lost during boarding");let P=!1,C=0;return{draw(S){if(P||!u)return;g.updateCamera(S);let B=performance.now();g.render(),P=!0,v.present().then(()=>{P=!1,a||(C=performance.now()-B>42?C+1:Math.max(0,C-1),C>=6&&u&&r())},()=>{u&&r()})},close:_}}catch(v){throw _(),v}}export{ht as traceDeck};
