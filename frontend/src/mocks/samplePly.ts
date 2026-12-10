// 뷰어 확인용 가짜 결과. 정육면체 표면에 색이 다른 가우시안을 배치한 3DGS PLY를 만든다.
// 실제 재구성 결과와 좌표계·스케일이 다르므로 뷰어 동작 확인에만 쓴다.
const properties = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
  'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']
const shC0 = 0.28209479177387814
const gridSize = 24

export function createSamplePly(): Uint8Array {
  const points: number[][] = []
  for (let face = 0; face < 6; face += 1) {
    const axis = face % 3
    const side = face < 3 ? -1 : 1
    for (let i = 0; i < gridSize; i += 1) {
      for (let j = 0; j < gridSize; j += 1) {
        const u = (i / (gridSize - 1)) * 2 - 1
        const v = (j / (gridSize - 1)) * 2 - 1
        const position = [0, 0, 0]
        position[axis] = side
        position[(axis + 1) % 3] = u
        position[(axis + 2) % 3] = v
        const color = [0.3 + 0.2 * axis, 0.45 + 0.15 * (u + 1), 0.4 + 0.15 * (v + 1)]
        points.push([
          ...position,
          ...color.map(c => (c - 0.5) / shC0),
          3, // sigmoid(3) ≈ 0.95
          Math.log(0.05), Math.log(0.05), Math.log(0.05),
          1, 0, 0, 0,
        ])
      }
    }
  }

  const header = ['ply', 'format binary_little_endian 1.0', `element vertex ${points.length}`,
    ...properties.map(name => `property float ${name}`), 'end_header', ''].join('\n')
  const headerBytes = new TextEncoder().encode(header)
  const bytes = new Uint8Array(headerBytes.byteLength + points.length * properties.length * 4)
  bytes.set(headerBytes)
  const view = new DataView(bytes.buffer, headerBytes.byteLength)
  points.flat().forEach((value, index) => view.setFloat32(index * 4, value, true))
  return bytes
}
