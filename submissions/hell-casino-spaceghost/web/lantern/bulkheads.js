// A ray can admit a tile through the nearest doorway even when most of
// its lights are behind a solid wall. Use MAP01 to write depth once before
// blending those splats. Doom keeps its own colours and sprite clipping.
import { Mesh, BufferGeometry, Float32BufferAttribute, MeshBasicMaterial } from "./library.js";
import { riverWalls } from "./sight.js";
import { bay, barriers } from "./tiles.js";

export function partition(scene, walls = barriers) {
  const vertices = [];
  for (const [a,b,c,d,foot,head] of walls) {
    // A tangent is axis-aligned. Recess the depth surface just enough
    // that a Gaussian centred on the panelling still covers the edge of
    // its footprint at a grazing angle.
    const dx = -6*Math.sign(d-b), dz = 6*Math.sign(c-a);
    const x = a*bay+dx, z = b*bay+dz, u = c*bay+dx, v = d*bay+dz;
    vertices.push(x,foot,-z, u,foot,-v, u,head,-v,
                  x,foot,-z, u,head,-v, x,head,-z);
  }
  if (walls === barriers) {
    // Back faces from inside the deck. A ray that crosses the river
    // cannot see the trim of a second wing through the sky.
    for (const [x,y,u,v,head] of riverWalls()) {
      vertices.push(x,-128,-y, u,-128,-v, u,head,-v,
                    x,-128,-y, u,head,-v, x,head,-y);
    }
  } else {
    // Quay lifts cover one another where the two steps overlap.
    for (const [w,h] of [[128,5.86],[64,11.86]])
      vertices.push(-w,h,w, w,h,w, w,h,-w, -w,h,w, w,h,-w, -w,h,-w);
  }
  return depthWall(scene, vertices);
}

// The glass floor sees through to the projected grain. Stop the next
// riser and its metalwork from showing through the crest on the descent.
export function treads(scene) {
  const vertices = [];
  for (const side of [-1,1]) {
    let d = 0;
    for (let k=0; k<=5; ++k) {
      const end = k === 5 ? 576 : 128+32*k;
      const z = side < 0 ? end : -d, w = side < 0 ? d : -end, h = -8*k-.12;
      vertices.push(-224,h,z, 224,h,z, 224,h,w,
                    -224,h,z, 224,h,w, -224,h,w);
      d = end;
    }
  }
  return depthWall(scene, vertices);
}

// Only foreground splats belong in front of the pavement. In
// particular the horizon wrapped around a pavilion must stay behind it.
export function pavilionPlanes(scene, {ring, halfWidth: w}) {
  const n = ring ? -106 : -228, s = ring ? 106 : 264;
  const y = ring ? .02 : -.12;
  const points = [-w,y,s, w,y,s, w,y,n, -w,y,s, w,y,n, -w,y,n];
  if (!ring) {
    const roof = 164.12;
    points.push(-w,roof,n, w,roof,n, w,roof,s, -w,roof,n, w,roof,s, -w,roof,s);
  }
  return depthWall(scene, points);
}

function depthWall(scene, vertices) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(vertices,3));
  const material = new MeshBasicMaterial({colorWrite:false});
  const mesh = new Mesh(geometry,material);
  mesh.scale.setScalar(1/64);
  scene.add(mesh);
  return () => {
    scene.remove(mesh);
    geometry.dispose();
    material.dispose();
  };
}
