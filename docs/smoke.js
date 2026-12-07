// 即時流動煙霧：原生 WebGL + GLSL + FBM Noise。沒有外部資源、沒有影片。
const vertex = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'
const fragment = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 r;
uniform float t;
uniform float oct;
uniform float dens;

float hash(vec2 p){
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x),
             mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), f.x), f.y);
}
// 每一層旋轉並放大，避免格線感
float fbm(vec2 p){
  float v = 0., a = .5;
  mat2 m = mat2(1.62, 1.18, -1.18, 1.62);
  for (int i = 0; i < 6; i++) {
    if (float(i) >= oct) break;
    v += a * noise(p);
    p = m * p + 3.1;
    a *= .5;
  }
  return v;
}
void main(){
  vec2 uv = gl_FragCoord.xy / r;
  float asp = r.x / r.y;
  vec2 p = (uv - .5) * vec2(asp, 1.) * 2.4;
  vec2 dir = normalize(vec2(1., .72));           // 左下 → 右上
  float s = t * .05;
  vec2 q = p - dir * s * 1.6;                    // 整體漂移
  // domain warping：兩層位移讓煙霧自然翻滾、擴散
  vec2 w1 = vec2(fbm(q * 1.0 + vec2(0., s * .7)), fbm(q * 1.0 + vec2(5.2, 1.3) - s * .45));
  vec2 w2 = vec2(fbm(q * 1.9 + w1 * 2.0 + vec2(1.7, 9.2) + s * .9),
                 fbm(q * 1.9 + w1 * 2.0 + vec2(8.3, 2.8) - s * .6));
  float d  = fbm(q * 1.35 + w2 * 1.7);
  float dt = fbm(q * 3.1 - w1 * 1.4 + vec2(-s * .5, s * .8));   // 細部紋理，漂移方向不同 → 湍流
  d = mix(d, dt, .3);
  // 緩慢的消散與聚集：低頻亮度起伏，不會有重複接點
  float life = fbm(q * .55 + vec2(s * .25, -s * .2) + 11.);
  float body = smoothstep(.34, .8, d) * mix(.35, 1., smoothstep(.25, .75, life));
  // 沿對角線由左下延伸到右上的煙霧帶
  vec2 o = uv - vec2(.3, .3);
  vec2 dn = normalize(vec2(asp, .72));
  float dist = abs(o.x * asp * dn.y - o.y * dn.x);
  float band = exp(-dist * dist * 2.4);
  float amount = body * (.1 + .9 * band);
  float shade = .045 + amount * .32 * dens;             // 黑白灰，最亮約 #5a5a5a
  float vig = smoothstep(1.25, .35, length((uv - .5) * vec2(1., 1.1)));
  shade *= mix(.55, 1., vig);
  shade += (hash(gl_FragCoord.xy + fract(t)) - .5) / 255.;   // 抖色，避免色帶
  gl_FragColor = vec4(vec3(shade) * vec3(1., 1., 1.02), 1.);
}`

const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const coarse = matchMedia('(pointer: coarse), (max-width: 760px)')

export function createSmoke(canvas, onFail) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' })
  if (!gl) return onFail(), null
  const compile = (type, source) => {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null
  }
  const vs = compile(gl.VERTEX_SHADER, vertex)
  const fs = compile(gl.FRAGMENT_SHADER, fragment)
  const program = gl.createProgram()
  if (!vs || !fs) return onFail(), null
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return onFail(), null
  gl.useProgram(program)
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const location = gl.getAttribLocation(program, 'p')
  gl.enableVertexAttribArray(location)
  gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0)
  const uR = gl.getUniformLocation(program, 'r')
  const uT = gl.getUniformLocation(program, 't')
  const uO = gl.getUniformLocation(program, 'oct')
  const uD = gl.getUniformLocation(program, 'dens')
  let density = 1

  let running = false
  let frame = 0
  let last = 0
  let clock = 20 + Math.random() * 40      // 每次進入的起點不同
  let previous = 0
  const settings = () => coarse.matches
    ? { scale: .3, fps: 20, octaves: 4 }    // 手機：低解析度、低更新頻率、少一層噪聲
    : { scale: .5, fps: 60, octaves: 6 }
  function resize() {
    const { scale } = settings()
    const ratio = Math.min(devicePixelRatio || 1, 2) * scale
    const width = Math.max(2, Math.round(innerWidth * ratio))
    const height = Math.max(2, Math.round(innerHeight * ratio))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
      gl.viewport(0, 0, width, height)
    }
  }
  function draw() {
    resize()
    gl.uniform2f(uR, canvas.width, canvas.height)
    gl.uniform1f(uT, clock)
    gl.uniform1f(uO, settings().octaves)
    gl.uniform1f(uD, density)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  function tick(now) {
    if (!running) return
    frame = requestAnimationFrame(tick)
    const { fps } = settings()
    if (now - last < 1000 / fps - 1) return
    last = now
    clock += Math.min((now - previous) / 1000, .1)
    previous = now
    draw()
  }
  function start() {
    if (running || document.hidden) return
    canvas.hidden = false
    if (reduced.matches) { draw(); return }     // 減少動態：只畫一張靜止煙霧
    running = true
    previous = performance.now()
    frame = requestAnimationFrame(tick)
  }
  function stop() {
    running = false
    cancelAnimationFrame(frame)
  }
  function setDensity(value) {
    density = value
    if (!running && !canvas.hidden && reduced.matches) draw()
  }
  return { start, stop, draw, canvas, setDensity }
}
