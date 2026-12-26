// Count mandatory directed position records from TICK_END self positions.
// Input is native f32 (x,y), ordered by stable client index, then by tick.
#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <stdexcept>
#include <string>
#include <vector>

struct Position { float x, y; };
using Track = std::array<Position, 8>;
struct Counts { std::array<uint64_t, 4> near{}; uint64_t far = 0; };
static_assert(sizeof(Position) == 8);

static double distance2(Position a, Position b) {
    double dx = double(a.x) - b.x, dy = double(a.y) - b.y;
    return dx * dx + dy * dy;
}

static void count_pair(const Track &a, const Track &b, Counts &counts) {
    constexpr double far2 = 149.999 * 149.999;
    // Even a pair near on the first counted tick moves at most 30.06
    // relative units by the last one. Every counted pair ends within 150.
    if (distance2(a[7], b[7]) > far2) return;
    bool far = true;
    for (unsigned tick = 4; tick < 8; ++tick) {
        double d2 = distance2(a[tick], b[tick]);
        if (d2 <= 49.999 * 49.999) counts.near[tick - 4] += 2;
        if (d2 <= 50.001 * 50.001 || d2 > far2) far = false;
    }
    if (!far) return;
    // Grant the full entry grace period before requiring one far update.
    for (unsigned tick = 0; tick < 4; ++tick)
        if (distance2(a[tick], b[tick]) > far2) return;
    counts.far += 2;
}

static Counts census(const std::vector<Track> &players) {
    constexpr int width = 201, cell = 50, reach = 3;
    std::vector<std::vector<unsigned>> grid(width * width);
    Counts counts;
    for (unsigned i = 0; i < players.size(); ++i) {
        const Track &track = players[i];
        for (unsigned t = 1; t < track.size(); ++t)
            if (distance2(track[t-1], track[t]) > 5.01 * 5.01)
                throw std::runtime_error("position jump in a fixed-population trace");
        Position end = track.back();
        if (!(end.x >= 0 && end.x <= 10000 && end.y >= 0 && end.y <= 10000))
            throw std::runtime_error("position outside the world");
        int x = int(end.x / cell), y = int(end.y / cell);
        for (int row = std::max(0, y-reach); row <= std::min(width-1, y+reach); ++row)
            for (int col = std::max(0, x-reach); col <= std::min(width-1, x+reach); ++col)
                for (unsigned j : grid[row * width + col])
                    count_pair(track, players[j], counts);
        grid[y * width + x].push_back(i);
    }
    return counts;
}

int main(int argc, char **argv) {
    if (argc != 3 && argc != 5) {
        std::fputs("usage: visibility-floor PLAYERS positions.f32 [first_block blocks]\n", stderr);
        return 2;
    }
    unsigned long players = std::stoul(argv[1]);
    if (!players || players > 65000) return 2;
    unsigned first = argc == 5 ? std::stoul(argv[3]) : 0;
    unsigned limit = argc == 5 ? std::stoul(argv[4]) : UINT32_MAX;
    FILE *input = std::fopen(argv[2], "rb");
    if (!input) { std::perror(argv[2]); return 2; }
    std::vector<Position> frames(8 * players);
    std::vector<Track> tracks(players);
    std::puts("offset,near0,near1,near2,near3,far_once");
    for (unsigned block = 0; block < limit; ++block) {
        // Exclude the first eight captured ticks. Use four of them for entry history.
        uint64_t offset = 8 + 4 * (uint64_t(first) + block);
        if (fseeko(input, (offset - 4) * players * sizeof(Position), SEEK_SET)) return 2;
        size_t n = std::fread(frames.data(), sizeof(Position), frames.size(), input);
        if (n != frames.size()) {
            if (std::ferror(input) || argc == 5 || n > 4 * players) return 2;
            break;
        }
        for (size_t t = 0; t < 8; ++t)
            for (size_t i = 0; i < players; ++i) tracks[i][t] = frames[t * players + i];
        Counts counts = census(tracks);
        std::printf("%llu", (unsigned long long)offset);
        for (auto near : counts.near) std::printf(",%llu", (unsigned long long)near);
        std::printf(",%llu\n", (unsigned long long)counts.far);
    }
    return std::fclose(input) != 0;
}
