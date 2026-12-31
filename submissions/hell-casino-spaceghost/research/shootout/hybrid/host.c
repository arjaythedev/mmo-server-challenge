// Pinned to Bend 2.0.40's generated numeric function ABI. Keeping the native
// runtime initialized supplies a valid Env and avoids IPC or allocating closures per pair.
extern int relay_program(int argc, char **argv);
static Env relay_env;

uint8_t relay_bend_band(float dx, float dy) {
    Term result;
    if (!spin_classify(relay_env, &result, f32_rewrap(dx), f32_rewrap(dy))) abort();
    return (uint8_t)result;
}

static Term serve_game(Env e, Term *args, IoWork *work) {
    (void)args;
    (void)work;
    relay_env = e;
    char name[] = "meteor-relay";
    char *argv[] = {name, NULL};
    int code = relay_program(1, argv);
    if (code) exit(code);
    return term_pak(CID(Unit), 0);
}

static void __attribute__((constructor)) register_game(void) {
    io_eff(CID(host), serve_game);
}
