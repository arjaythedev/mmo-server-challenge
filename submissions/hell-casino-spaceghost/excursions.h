// Included after the shared weapon and movement simulation in arena.h.
#pragma once
static void hunt_spawn(ArenaRound *r, uint32_t now) {
    District *d = r->district;
    unsigned limit = 2 + d->wave;
    if (limit > DEAD_MAX)
        limit = DEAD_MAX;
    for (unsigned i = 0; i < limit; i++) {
        DeckDead *z = &d->dead[i];
        if (z->body.hp)
            continue;
        Fighter *p = &r->f[0];
        float angle = (i == 0 && !d->serial) ? 0 : district_roll(d, 1024) * (.006135923f);
        float radius = d->serial ? 132 + district_roll(d, 156) : 152;
        float x = p->x + sinf(angle) * radius, y = p->y + cosf(angle) * radius;
        if (!district_open(x, y, 9)) {
            DistrictPoint mark = district_marks[district_roll(d, MARKS)];
            x = mark.x;
            y = mark.y;
        }
        uint8_t kind = (uint8_t)district_roll(d, 6);
        *z = (DeckDead){.body = {.hp = 24 + (kind % 3) * 8, .x = x, .y = y},
                        .kind = kind,
                        .tag = ++d->serial,
                        .bite = now + 24};
        break;
    }
}
static Fighter *hunt_target(ArenaRound *r) {
    Fighter *p = &r->f[0], *target = NULL;
    float sn = sinf(p->yaw * turn_radians), cs = cosf(p->yaw * turn_radians), best = INFINITY;
    const ArcadeGun gun = arcade_guns[p->gun];
    for (unsigned i = 0; i < DEAD_MAX; i++) {
        Fighter *z = &r->district->dead[i].body;
        if (!z->hp)
            continue;
        float cost;
        if (p->shot.on) {
            cost = hypotf(z->x - p->shot.x - p->shot.dx, z->y - p->shot.y - p->shot.dy);
        } else {
            float dx = z->x - p->x, dy = z->y - p->y, forward = dx * sn + dy * cs;
            if (forward < 0 ||
                fabsf(dx * cs - dy * sn) > 12 + gun.radius + (gun.kind == FAN ? forward * .055f : 0) ||
                !district_clear(p->x, p->y, z->x, z->y))
                continue;
            cost = forward;
        }
        if (cost < best) {
            best = cost;
            target = z;
        }
    }
    return target;
}
static void hunt_tick(ArenaRound *r, uint32_t now, ArenaCash cash, ArenaSend send) {
    District *d = r->district;
    Fighter *p = &r->f[0];
    for (unsigned i = 0; i < CACHES; i++) {
        DistrictPoint c = district_caches[i];
        if (p->hp < 100 && (d->caches & (1u << i)) && hypotf(p->x - c.x, p->y - c.y) < 40) {
            d->caches &= ~(1u << i);
            p->hp = p->hp > 75 ? 100 : p->hp + 25;
        }
    }
    if (d->return_ready && fabsf(p->x) < 48 &&
        ((d->last_y < -56 && p->y >= -56) || (d->last_y > -56 && p->y <= -56))) {
        district_leave(r, 0, 10, now, cash, send);
        return;
    }
    if (hypotf(p->x, p->y + 56) > 55)
        d->return_ready = true;
    d->last_y = p->y;
    unsigned age = now - r->born;
    d->wave = 1 + age / 400;
    if ((int32_t)(now - d->next_spawn) >= 0) {
        hunt_spawn(r, now);
        d->next_spawn = now + (d->wave < 8 ? 38 - 4 * d->wave : 6);
    }
    Fighter dummy = {.x = 30000, .y = 30000};
    Fighter *target = hunt_target(r);
    ArcadeBlast blast = {0};
    arena_fire(p, target ? target : &dummy, now, true, &blast);
    unsigned kills = target && !target->hp;
    if (blast.exploded) {
        ArcadeShot shot = blast.shot;
        ArcadeGun gun = arcade_guns[shot.gun];
        for (unsigned i = 0; i < DEAD_MAX; i++) {
            Fighter *m = &d->dead[i].body;
            if (!m->hp || m == target)
                continue;
            float dz = fmaxf(0, fmaxf(1 - shot.z, shot.z - (m->tiny ? 23 : m->large ? 63 : 50)));
            if (hypotf(hypotf(m->x - shot.x, m->y - shot.y), dz) < gun.radius &&
                district_clear(m->x, m->y, shot.x, shot.y)) {
                arena_damage(m, gun, gun.damage + 2 * p->edge[0]);
                if (!m->hp)
                    kills++;
            }
        }
    }
    if (kills) {
        d->kills += kills;
        if (d->kills >= 3u * (d->earned + 1u) && (int32_t)(now - d->next_pay) >= 0 &&
            cash(p->id, 0) < 1000000) {
            cash(p->id, 1);
            d->earned++;
            d->next_pay = now + 200;
        }
    }
    district_flow(d, district_cell(p->x, p->y));
    for (unsigned i = 0; i < DEAD_MAX; i++) {
        DeckDead *z = &d->dead[i];
        Fighter *m = &z->body;
        if (!m->hp)
            continue;
        if (m->slow) {
            m->slow--;
            continue;
        }
        if (m->tiny)
            m->tiny--;
        if (m->large)
            m->large--;
        float dx = p->x - m->x, dy = p->y - m->y;
        float dist = hypotf(dx, dy);
        bool visible = district_clear(m->x, m->y, p->x, p->y);
        if (visible && dist < 30) {
            if ((int32_t)(now - z->bite) >= 0) {
                arena_damage(p, arcade_guns[0], 4 + d->wave + (z->kind % 3));
                z->bite = now + 18;
            }
            continue;
        }
        if (!visible) {
            int cell = district_cell(m->x, m->y);
            if (cell >= 0 && d->route[cell] >= 0) {
                DistrictPoint next = district_center(d->route[cell]);
                dx = next.x - m->x;
                dy = next.y - m->y;
            }
        }
        float speed = 2.15f + d->wave * .89f + (i % 3) * .26f;
        float scale = speed / fmaxf(1, hypotf(dx, dy));
        float x = m->x + dx * scale, y = m->y + dy * scale;
        if (district_open(x, m->y, 7))
            m->x = x;
        if (district_open(m->x, y, 7))
            m->y = y;
    }
    if (!p->hp || age >= DISTRICT_TICKS) {
        district_leave(r, 0, 9, now, cash, send);
        return;
    }
    if (!(now & 1))
        arena_send_state(r, 0, now, 2, 0, send);
}
static void district_service(ArenaRound *r, uint32_t now, ArenaCash cash, ArenaSend send) {
    District *d = r->district;
    for (unsigned i = 0; i < 2; i++)
        if (r->f[i].id)
            arena_walk(&r->f[i], now, true);
    if (r->site == 3) {
        hunt_tick(r, now, cash, send);
        return;
    }
    Fighter targets[] = {r->f[0], r->f[1]};
    for (unsigned i = 0; i < 2; i++) {
        if (!r->f[i].id)
            continue;
        Fighter dummy = {.x = 30000, .y = 30000};
        arena_fire(&r->f[i], r->f[1 - i].id ? &targets[1 - i] : &dummy, now, true, NULL);
    }
    for (unsigned i = 0; i < 2; i++) {
        Fighter *f = &r->f[i];
        if (!f->id)
            continue;
        f->hp = targets[i].hp;
        f->tiny = targets[i].tiny;
        f->large = targets[i].large;
        f->slow = targets[i].slow;
        unsigned result = 0;
        if (!f->hp)
            result = 8;
        else if (now - r->born >= DISTRICT_TICKS)
            result = 10;
        else {
            for (unsigned j = 0; j < CACHES; j++) {
                DistrictPoint pt = district_caches[j];
                if ((d->caches & (1u << j)) && hypotf(f->x - pt.x, f->y - pt.y) < 40) {
                    d->caches &= ~(1u << j);
                    d->cargo[i] += 2;
                }
            }
            if (d->drop && hypotf(f->x - d->drop_x, f->y - d->drop_y) < 40) {
                d->cargo[i] += d->drop;
                d->drop = 0;
            }
            if (d->cargo[i] && hypotf(f->x - district_lift.x, f->y - district_lift.y) < 52)
                result = 7;
        }
        if (result) {
            bool last = !r->f[1 - i].id;
            district_leave(r, i, result, now, cash, send);
            if (last)
                return;
        } else if (!(now & 1))
            arena_send_state(r, i, now, 2, 0, send);
    }
}
