/* Independent binary32 audit; not execution of the Rust server. */
#include <assert.h>
#include <float.h>
#include <fenv.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#define GRID 400u
#define SIZE 10000.0f
#define CELL 25.0f
#define STEP 5.0f
#define DIR_LIMIT 1.125f
static uint32_t bits(float v) { uint32_t b; memcpy(&b,&v,4); return b; }
static float value(uint32_t b) { float v; memcpy(&v,&b,4); return v; }
static unsigned cell(float v) {
    unsigned q=(unsigned)(v/CELL);
    return q<GRID?q:GRID-1;
}
static float proposal(float x,float d) {
    float p=x+d*STEP;
    return p<0.0f?0.0f:p>SIZE?SIZE:p;
}
static float lower[GRID+1];
static void thresholds(void) {
    lower[0]=0.0f; lower[GRID]=INFINITY;
    for (unsigned c=1;c<GRID;++c) {
        uint32_t lo=0,hi=bits(SIZE);
        while(lo<hi) {
            uint32_t mid=lo+(hi-lo)/2;
            if(cell(value(mid))>=c) hi=mid; else lo=mid+1;
        }
        lower[c]=value(lo);
        assert(cell(lower[c])==c);
        assert(cell(value(lo-1))==c-1);
        assert(lower[c]>=c*CELL-1.0f && lower[c]<=c*CELL);
        assert(lower[c-1]<lower[c]);
    }
}
static void check_coordinate(uint32_t b) {
    float x=value(b);
    unsigned c=cell(x);
    unsigned integer=((unsigned)x)/25u;
    if(integer>=GRID) integer=GRID-1;
    unsigned located=integer;
    if(located<GRID-1 && x>=lower[located+1]) ++located;
    assert(c==located);
    assert(x>=lower[c] && x<lower[c+1]);
    assert((double)x>=(double)c*25-1.0);
    assert((double)x<=(double)(c+1)*25+1.0);
    /* RN arithmetic and clamp are monotone in direction. Check the
       two extreme directions and zero for every starting coordinate. */
    float low=proposal(x,-DIR_LIMIT), high=proposal(x,DIR_LIMIT);
    assert(proposal(x,0.0f)==x);
    assert(low<=x && x<=high);
    assert((double)x-(double)low<=6.0);
    assert((double)high-(double)x<=6.0);
}
static void check_tables(void) {
    for(unsigned y=0;y<=8;++y) for(unsigned x=0;x<=8;++x) {
        int xl=(int)x*25-27, yl=(int)y*25-27;
        int xh=(int)(x+1)*25+2, yh=(int)(y+1)*25+2;
        if(xl<0)xl=0;
        if(yl<0)yl=0;
        int lo=xl*xl+yl*yl, hi=xh*xh+yh*yh;
        assert((float)xl*xl+(float)yl*yl==(float)lo);
        assert((float)xh*xh+(float)yh*yh==(float)hi);
        assert(lo<=hi && hi<(1<<24));
    }
    assert((9*25-27)>155);
}

/* Decode the actual exponent/significand fields independently of
   native arithmetic. Every binary32 value is exact in binary64. */
static double decode_finite(uint32_t b) {
    unsigned e=(b>>23)&255u;
    uint32_t frac=b&UINT32_C(0x7fffff);
    assert(e!=255u);
    uint32_t m=e?frac+UINT32_C(0x800000):frac;
    double v=ldexp((double)m,e?(int)e-150:-149);
    return (b&UINT32_C(0x80000000))?-v:v;
}
static uint32_t audit_rng=UINT32_C(0x92b47601);
static uint32_t audit_next(void) {
    audit_rng^=audit_rng<<13;
    audit_rng^=audit_rng>>17;
    audit_rng^=audit_rng<<5;
    return audit_rng;
}
static float world_clamp(float x) {
    return x<0.0f?0.0f:x>SIZE?SIZE:x;
}
static float uniform_world(void) {
    return (float)(audit_next()%UINT32_C(10000001))/1000.0f;
}
static float offset(float radius) {
    return ((float)(audit_next()%UINT32_C(20001))-10000.0f)*(radius/10000.0f);
}
static float distance_squared(float sx,float sy,float vx,float vy) {
    float dx=sx-vx,dy=sy-vy;
    return dx*dx+dy*dy;
}
static void check_nearest_and_temporal_pairs(void) {
    const double coarse=1.0/1024.0;
    unsigned certified=0;
    /* These are independent sampled native checks, not a universal
       pair enumeration. The exhaustive coordinate pass below remains
       unchanged in complexity. The exact format/nearest-neighbor
       lemmas in NativeBounds.lean establish the mathematical bound. */
    for(unsigned i=0;i<131072u;++i) {
        uint32_t xb=audit_next()%(bits(SIZE)+1u);
        uint32_t db=audit_next()%(bits(DIR_LIMIT)+1u);
        if(audit_next()&1u)db|=UINT32_C(0x80000000);
        float x=value(xb),d=value(db);
        assert(decode_finite(xb)==(double)x);
        assert(decode_finite(db)==(double)d);
        float p=d*STEP,s=x+p;
        assert(fabs((double)p-5.0*(double)d)<=coarse);
        assert(fabs((double)s-((double)x+(double)p))<=coarse);
        assert(fabs((double)proposal(x,d)-(double)x)<=6.0);
        float y=value(audit_next()%(bits(SIZE)+1u));
        assert(fabs((double)(x-y)-((double)x-(double)y))<=coarse);

        float vx=uniform_world(),vy=uniform_world();
        float sx=world_clamp(vx+offset(55.0f));
        float sy=world_clamp(vy+offset(55.0f));
        float ovx=world_clamp(vx+offset(25.0f));
        float ovy=world_clamp(vy+offset(25.0f));
        float osx=world_clamp(sx+offset(25.0f));
        float osy=world_clamp(sy+offset(25.0f));
        float subject=fmaxf(fabsf(sx-osx),fabsf(sy-osy));
        float viewer=fmaxf(fabsf(vx-ovx),fabsf(vy-ovy));
        if(2.0f*(subject+viewer)<=99.0f &&
           distance_squared(sx,sy,vx,vy)<=2500.0f) {
            assert(distance_squared(osx,osy,ovx,ovy)<=22500.0f);
            ++certified;
        }
    }
    assert(certified>1000u);
    printf("Native finite-format and temporal pair audit: %u certified pairs\n",certified);
}

int main(int argc,char **argv) {
    assert(sizeof(float)==4 && FLT_RADIX==2 && FLT_MANT_DIG==24);
    assert(FLT_MAX_EXP==128 && FLT_EVAL_METHOD==0);
    assert(fegetround()==FE_TONEAREST);
    assert(bits(1.0f)==UINT32_C(0x3f800000));
    assert(value(1)>0.0f);
    thresholds(); check_tables();
    check_nearest_and_temporal_pairs();
    int full=argc==2 && strcmp(argv[1],"--exhaustive")==0;
    assert(argc==1 || full);
    uint32_t last=bits(SIZE), stride=full?1u:257u;
    uint64_t checked=0;
    for(uint32_t b=0;b<=last;b+=stride) {
        check_coordinate(b); ++checked;
    }
    check_coordinate(last); ++checked;
    for(unsigned c=1;c<GRID;++c) {
        uint32_t b=bits(lower[c]);
        for(int delta=-16;delta<=16;++delta) {
            check_coordinate((uint32_t)((int64_t)b+delta)); ++checked;
        }
    }
    printf("Native binary32 audit: PASS (%s, %llu coordinate checks, %u thresholds)\n",
           full?"exhaustive":"sampled",(unsigned long long)checked,GRID-1);
    return 0;
}
