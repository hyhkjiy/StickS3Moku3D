constexpr int W = 135, H = 240;
uint16_t colors[W*H];
int16_t depthBuffer[W*H];
uint8_t bodyMask[W*H];
unsigned renderedFrames = 0;
float squash = 1, spring = 0;

void renderFrame(uint32_t now, float dt) {
  using S = MokuState;
  const bool asleep = petState == S::Sleeping;
  const float age = (now-stateStartedAtMs)*0.001f;
  const float hop = petState == S::Happy ? fabsf(sinf(age*4.33f))*8 : 0;
  const float target = asleep ? 0.40f : 1 + 0.035f*sinf(now*0.004f) + hop*0.012f;
  spring += ((target-squash)*90 - spring*13)*dt;
  squash += spring*dt;
  const float spread = 1/sqrtf(squash);
  const float c = cosf(yaw), s = sinf(yaw), lift = cosf(pitch), tilt = sinf(pitch);
  const uint16_t bg = M5.Display.color565(5,7,11);
  std::fill_n(colors,W*H,bg);
  std::fill_n(depthBuffer,W*H,INT16_MIN);
  std::fill_n(bodyMask,W*H,0);
  bool drawingBody=false;
  ++renderedFrames;
  int halfWidth = 1, top = H, bottom = 0;
  auto project = [&](float x,float y,float z,uint16_t color,bool face,bool thick) {
    const float h = z/32;
    x = x*spread + shear*h*h;
    y *= spread;
    z = z*squash + hop;
    const float front = s*x+c*y;
    int px = lroundf(67+3*(c*x-s*y)), py = lroundf(180+3*(front*tilt-z*lift));
    const int radius = face ? 0 : (thick ? 2 : 1);
    if (px<radius || px>=W-radius || py<radius || py>=H-radius) return;
    const int depth = lroundf((front*lift+z*tilt)*64);
    for(int dy=-radius;dy<=radius;++dy) for(int dx=-radius;dx<=radius;++dx) {
      int d=dx*dx+dy*dy;
      if(d>radius*radius+1) continue;
      int i=(py+dy)*W+px+dx;
      if(face) {
        if(bodyMask[i]) colors[i]=color;
      } else if(depth-d*5>depthBuffer[i]) {
        colors[i]=color;
        depthBuffer[i]=depth-d*5;
        bodyMask[i]=drawingBody;
      }
    }
    halfWidth = std::max(halfWidth, abs(px-67)+radius);
    top = std::min(top,py-radius); bottom = std::max(bottom,py+radius);
  };
  for (const auto& v : voxels) {
    const Part p = v.part;
    drawingBody = p==Part::Body;
    if (asleep && p>Part::EarR) continue;
    if (p==Part::FlameBlue && petState==S::Angry) continue;
    if (p==Part::FlameAngry && petState!=S::Angry) continue;
    if (p==Part::HoloKbd && petState!=S::Working) continue;
    float x=v.x-18.5f, y=v.y-18.5f, z=v.z;
    if (p==Part::EarR && petState==S::Listening) z += std::max(0.f,z-33.4f)*1.05f;
    if (p==Part::HandL || p==Part::HandR) {
      if (petState==S::Working) { y+=5.4f; z-=5.4f+sinf(now*0.018f+(p==Part::HandL ? PI : 0)); }
      if (petState==S::Happy || petState==S::Waking) z+=10.5f;
      if (petState==S::Sleepy && p==Part::HandL) z+=6.4f;
    }
    if (p==Part::HoloKbd) z -= (v.y-36.5f)*0.55f;
    const float light = ((c*v.nx-s*v.ny)*-0.52f+(s*v.nx+c*v.ny)*0.48f+v.nz*0.70f)/127;
    const float shade = p>=Part::FlameBlue ? 1.10f : 1.01f+0.15f*light;
    auto channel = [&](int value){return std::min(255,int(value*shade));};
    project(x,y,z,M5.Display.color565(channel(v.r),channel(v.g),channel(v.b)),false,p!=Part::HoloKbd);
  }
  drawingBody=false;
  if (c > -0.65f) {
    bool blink = (petState==S::Idle || petState==S::Listening) && now%3300<100;
    const auto& f = faces[blink ? size_t(S::Count) : size_t(petState)];
    constexpr int columns=22*faceSamples;
    float cheekX[columns], cheekY[columns];
    bool visible[columns];
    for(int u=0;u<columns;u++) {
      const float angle=(u-(columns-1)*0.5f)*0.92f/(faceSamples*12.4f);
      const float sn=sinf(angle), cs=cosf(angle);
      visible[u]=c*cs+s*sn>0.10f;
      cheekX[u]=12.4f*sn; cheekY[u]=12.4f*cs-1.5f;
    }
    for (unsigned i=0;i<f.count;++i) {
      const auto& t=f.pixels[i];
      if(!visible[t.u]) continue;
      float z=(asleep ? 27.f : 31.f)-((t.v+0.5f)/faceSamples-0.5f)*(asleep ? 0.50f : 0.95f)/squash;
      project(cheekX[t.u],cheekY[t.u],z,t.color,true,false);
    }
  }
  const uint16_t rim = M5.Display.color565(44,56,76);
  for (int i=W+1;i<W*(H-1)-1;++i) {
    if (i%W==0 || i%W==W-1 || depthBuffer[i]>INT16_MIN) continue;
    for (int off : {-1,1,-W,W}) if (depthBuffer[i+off]>INT16_MIN) { colors[i]=rim; break; }
  }
  const uint16_t cyan = M5.Display.color565(68,214,255);
  if (petState==S::Listening) {
    const float voice = constrain(latestSoundFeatures.rms / 2200.f,0.f,1.f);
    for (int wave=0;wave<2;++wave) {
      float radius = 4.2f+fmodf(now*0.0022f+wave*0.5f,1.f)*(5.2f+voice*3.4f);
      for (int deg=-38;deg<=38;deg+=4) {
        float a=deg*DEG_TO_RAD;
        project(11.6f+radius*cosf(a),1,33+radius*sinf(a),cyan,false,true);
      }
    }
  } else if (petState==S::Dizzy) {
    for (int n=0;n<28;++n) {
      float a=n*TWO_PI/28+age*1.65f;
      project(9.6f*cosf(a),9.6f*sinf(a),28.5f+1.8f*sinf(a+0.6f),cyan,false,n==0);
    }
  } else if (asleep) {
    const float phase=fmodf(age*0.42f,1.f);
    const int glyph[]={7,1,2,7};
    for(int y=0;y<4;++y) for(int x=0;x<3;++x) if(glyph[y] & (4>>x))
      project((7+3*sinf(phase*TWO_PI)+x)/spread,4.2f/spread,(13+phase*20-y)/squash,cyan,false,false);
  } else if (petState==S::Angry) {
    const float p=std::min(age/1.35f,1.f);
    for(int n=0;n<6;++n) {
      float a=n*TWO_PI/6;
      float r=11+11*sinf(p*PI);
      project(r*cosf(a),r*sinf(a),12+15*sinf(p*PI),rim,false,true);
    }
  }
  const float zoom = constrain(67.f/(halfWidth+2),1.f,1.2f);
  const float viewH = H/zoom;
  const float viewY = constrain((H-viewH)/2,std::max(0.f,bottom+2-viewH),float(std::max(0,top-2)));
  int sourceX[W];
  for (int x=0;x<W;++x) sourceX[x]=int((W-W/zoom)/2+(x+0.5f)/zoom);
  auto& display = M5.Display;
  uint16_t row[W];
  if (!canvasReady) display.startWrite();
  for (int y=0;y<H;++y) {
    int offset=std::min(H-1,int(viewY+(y+0.5f)/zoom))*W;
    for (int x=0;x<W;++x) row[x]=colors[offset+sourceX[x]];
    if (canvasReady) animationCanvas.pushImage(0,y,W,1,row);
    else display.pushImage(0,y,W,1,row);
  }
  if (canvasReady) animationCanvas.pushSprite(0,0);
  else display.endWrite();
}
