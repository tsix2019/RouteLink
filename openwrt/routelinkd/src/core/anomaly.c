#include <stdlib.h>
#include <string.h>

#include "core/anomaly.h"
#include "core/classify.h"
#include "core/util.h"

/* Idle segments folded into the average at most (8 days): it is close to 0 by then. */
#define IDLE_MAX (8 * RL_AN_AVG_SEGS)

typedef struct {
	uint32_t rx[RL_AN_RING], tx[RL_AN_RING]; /* KiB per minute; slot = minute % RL_AN_RING */
	uint32_t last;                           /* newest minute (minutes since the epoch), 0 = none yet */
	uint32_t avg;                            /* KiB per segment, moving average */
	uint32_t alerted[RL_ANOMALY_KINDS];      /* minute of the last alert + 1, 0 = never */
	uint16_t segs;                           /* segments closed (saturating) */
} dev_state;

struct rl_anomaly_state {
	dev_state **devs; /* by device index; NULL until it had internet traffic */
	size_t cap, n;
};

static uint32_t clamp32(uint64_t v)
{
	return v > UINT32_MAX ? UINT32_MAX : (uint32_t)v;
}

static uint32_t kib(uint64_t bytes)
{
	return clamp32((bytes >> 10) + ((bytes & 1023) >= 512));
}

static uint32_t sat_add(uint32_t a, uint32_t b)
{
	return a > UINT32_MAX - b ? UINT32_MAX : a + b;
}

rl_anomaly_state *rl_anomaly_new(void)
{
	rl_anomaly_state *s = calloc(1, sizeof(*s));
	if (!s)
		abort();
	return s;
}

void rl_anomaly_reset(rl_anomaly_state *s)
{
	for (size_t i = 0; i < s->cap; i++)
		free(s->devs[i]);
	free(s->devs);
	s->devs = NULL;
	s->cap = s->n = 0;
}

void rl_anomaly_free(rl_anomaly_state *s)
{
	if (!s)
		return;
	rl_anomaly_reset(s);
	free(s);
}

size_t rl_anomaly_bytes(const rl_anomaly_state *s)
{
	return s->cap * sizeof(dev_state *) + s->n * sizeof(dev_state);
}

static dev_state *get(rl_anomaly_state *s, uint16_t dev)
{
	if (dev >= s->cap) {
		size_t cap = s->cap ? s->cap : 64;
		while (cap <= dev)
			cap *= 2;
		dev_state **p = realloc(s->devs, cap * sizeof(*p));
		if (!p)
			abort();
		memset(p + s->cap, 0, (cap - s->cap) * sizeof(*p));
		s->devs = p;
		s->cap = cap;
	}
	if (!s->devs[dev]) {
		s->devs[dev] = calloc(1, sizeof(dev_state));
		if (!s->devs[dev])
			abort();
		s->n++;
	}
	return s->devs[dev];
}

/* KiB received and sent in the newest `minutes` minutes (ending at d->last). */
static void window(const dev_state *d, uint32_t minutes, uint64_t *rx, uint64_t *tx)
{
	*rx = *tx = 0;
	for (uint32_t i = 0; i < minutes && i < RL_AN_RING; i++) {
		uint32_t slot = (d->last - i) % RL_AN_RING;
		*rx += d->rx[slot];
		*tx += d->tx[slot];
	}
}

/* A running mean for the first RL_AN_AVG_SEGS segments, an exponential average after. */
static void close_segment(dev_state *d, uint32_t kib15)
{
	uint32_t w = d->segs < RL_AN_AVG_SEGS ? d->segs + 1u : RL_AN_AVG_SEGS;
	d->avg = (uint32_t)((int64_t)d->avg + ((int64_t)kib15 - (int64_t)d->avg) / (int64_t)w);
	if (d->segs < UINT16_MAX)
		d->segs++;
}

/* Moves the ring on to minute m (> d->last): ended segments go into the average, skipped minutes are 0. */
static void advance(dev_state *d, uint32_t m)
{
	uint32_t from = d->last / RL_AN_SEG, to = m / RL_AN_SEG;
	if (to > from) {
		uint64_t rx, tx;
		window(d, d->last % RL_AN_SEG + 1, &rx, &tx);
		close_segment(d, clamp32(rx + tx));
		uint32_t idle = to - from - 1;
		for (uint32_t i = 0; i < idle && i < IDLE_MAX; i++)
			close_segment(d, 0);
	}
	for (uint32_t i = 1; i <= m - d->last && i <= RL_AN_RING; i++) {
		uint32_t slot = (d->last + i) % RL_AN_RING;
		d->rx[slot] = d->tx[slot] = 0;
	}
	d->last = m;
}

static bool cooled(const dev_state *d, rl_anomaly_kind k, uint32_t m)
{
	uint32_t at = d->alerted[k];
	return !at || (m + 1 >= at && m + 1 - at >= RL_AN_COOLDOWN);
}

static void report(dev_state *d, const rl_anomaly *a, uint32_t m, rl_anomaly_cb cb, void *ctx)
{
	d->alerted[a->kind] = m + 1;
	cb(a, ctx);
}

static void judge(dev_state *d, const rl_rec *r, uint32_t m, rl_anomaly_cb cb, void *ctx)
{
	int64_t end = ((int64_t)m + 1) * 60;
	uint64_t rx, tx;

	window(d, RL_AN_SEG, &rx, &tx);
	uint64_t b15 = (rx + tx) << 10;
	uint64_t usual = RL_MAX((uint64_t)d->avg << 10, RL_AN_SPIKE_FLOOR);
	if (d->segs >= RL_AN_SPIKE_SEGS && b15 >= RL_AN_SPIKE_MIN && b15 * 10 >= usual * RL_AN_SPIKE_RATIO10 &&
	    cooled(d, RL_ANOMALY_SPIKE, m)) {
		uint32_t ratio10 = clamp32(b15 * 10 / usual);
		rl_anomaly a = { .kind = RL_ANOMALY_SPIKE,
				 .dev = r->dev,
				 .ts = end,
				 .value = b15,
				 .ratio10 = ratio10,
				 .severe = ratio10 >= RL_AN_SPIKE_SEVERE_RATIO10 || b15 >= RL_AN_SPIKE_SEVERE };
		report(d, &a, m, cb, ctx);
	}

	window(d, RL_AN_RING, &rx, &tx);
	uint64_t up = tx << 10, all = (rx + tx) << 10;
	if (up >= RL_AN_UP_MIN && up * 100 >= all * RL_AN_UP_SHARE && cooled(d, RL_ANOMALY_UPLOAD, m)) {
		rl_anomaly a = { .kind = RL_ANOMALY_UPLOAD,
				 .dev = r->dev,
				 .ts = end,
				 .value = up,
				 .share = (uint32_t)(up * 100 / all),
				 .severe = up >= RL_AN_UP_SEVERE };
		report(d, &a, m, cb, ctx);
	}

	if (r->conns >= RL_AN_CONNS && cooled(d, RL_ANOMALY_CONNS, m)) {
		rl_anomaly a = { .kind = RL_ANOMALY_CONNS, .dev = r->dev, .ts = end, .value = r->conns };
		report(d, &a, m, cb, ctx);
	}
}

void rl_anomaly_feed(rl_anomaly_state *s, const rl_rec *r, rl_anomaly_cb cb, void *ctx)
{
	if (r->cls != RL_CLASS_INTERNET || r->dev > RL_DEV_MAX || r->ts < 60)
		return;
	uint32_t m = (uint32_t)(r->ts / 60);
	dev_state *d = get(s, r->dev);
	if (!d->last)
		d->last = m;
	else if (m > d->last)
		advance(d, m);
	else if (d->last - m >= RL_AN_RING)
		return;
	uint32_t slot = m % RL_AN_RING;
	d->rx[slot] = sat_add(d->rx[slot], kib(r->rx));
	d->tx[slot] = sat_add(d->tx[slot], kib(r->tx));
	if (cb && m == d->last)
		judge(d, r, m, cb, ctx);
}

void rl_anomaly_mark(rl_anomaly_state *s, uint16_t dev, rl_anomaly_kind k, int64_t ts)
{
	if (dev > RL_DEV_MAX || k >= RL_ANOMALY_KINDS || ts < 60)
		return;
	dev_state *d = get(s, dev);
	uint32_t at = (uint32_t)(ts / 60);
	if (at > d->alerted[k])
		d->alerted[k] = at;
}

rl_event_type rl_anomaly_event(rl_anomaly_kind k)
{
	switch (k) {
	case RL_ANOMALY_SPIKE:
		return RL_EV_TRAFFIC_SPIKE;
	case RL_ANOMALY_UPLOAD:
		return RL_EV_UPLOAD_HIGH;
	default:
		return RL_EV_CONNS_HIGH;
	}
}

int rl_anomaly_kind_of(rl_event_type t)
{
	switch (t) {
	case RL_EV_TRAFFIC_SPIKE:
		return RL_ANOMALY_SPIKE;
	case RL_EV_UPLOAD_HIGH:
		return RL_ANOMALY_UPLOAD;
	case RL_EV_CONNS_HIGH:
		return RL_ANOMALY_CONNS;
	default:
		return -1;
	}
}
