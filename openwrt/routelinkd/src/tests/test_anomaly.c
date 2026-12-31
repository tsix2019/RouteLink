#include <stdlib.h>

#include "t.h"

#include "core/anomaly.h"
#include "core/classify.h"

#define KIB 1024ull
#define MIB (1ull << 20)
/* minute 0 of the tests starts a 15-minute segment: its minute number is a multiple of 15 */
#define T0 ((int64_t)1800000000 - (1800000000 % 900))

typedef struct {
	rl_anomaly got[16];
	int n;
} sink;

static void on_anomaly(const rl_anomaly *a, void *ctx)
{
	sink *s = ctx;
	if (s->n < 16)
		s->got[s->n] = *a;
	s->n++;
}

static rl_rec rec(int minute, uint16_t dev, uint64_t rx, uint64_t tx, uint32_t conns)
{
	return (rl_rec){ .ts = T0 + (int64_t)minute * 60, .dev = dev, .cls = RL_CLASS_INTERNET, .rx = rx, .tx = tx,
			 .conns = conns };
}

/* Feeds minutes [from, to) of one device with the same bytes; returns how many anomalies came out. */
static int feed(rl_anomaly_state *st, sink *s, int from, int to, uint16_t dev, uint64_t rx, uint64_t tx)
{
	int before = s->n;
	for (int m = from; m < to; m++) {
		rl_rec r = rec(m, dev, rx, tx, 0);
		rl_anomaly_feed(st, &r, on_anomaly, s);
	}
	return s->n - before;
}

static int one(rl_anomaly_state *st, sink *s, rl_rec r)
{
	int before = s->n;
	rl_anomaly_feed(st, &r, on_anomaly, s);
	return s->n - before;
}

static void spike(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	T_EQ_I64(feed(st, &s, 0, 60, 1, MIB, 0), 0);      /* four segments of 15 MiB: the usual */
	T_EQ_I64(feed(st, &s, 60, 72, 1, 6 * MIB, 0), 0); /* 75 MiB in the last 15 minutes: below 80 MiB */
	T_EQ_I64(feed(st, &s, 72, 73, 1, 6 * MIB, 0), 1); /* 2 + 13 × 6 = 80 MiB */
	T_EQ_I64(s.got[0].kind, RL_ANOMALY_SPIKE);
	T_EQ_I64(s.got[0].dev, 1);
	T_EQ_U64(s.got[0].value, 80 * MIB);
	T_EQ_I64(s.got[0].ratio10, 53); /* 80 / 15 */
	T_ASSERT(!s.got[0].severe);
	T_EQ_I64(s.got[0].ts, T0 + 73 * 60); /* end of the minute that set it off */
	/* an hour of cooldown, and by then the average has caught up: 90 MiB per segment is the usual now */
	T_EQ_I64(feed(st, &s, 73, 135, 1, 6 * MIB, 0), 0);
	rl_anomaly_free(st);
}

static void spike_needs_history(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	feed(st, &s, 0, 30, 1, MIB, 0);                    /* two segments only */
	T_EQ_I64(feed(st, &s, 30, 45, 1, 10 * MIB, 0), 0); /* 150 MiB, but not judged yet */
	rl_anomaly_free(st);
}

static void spike_severe_and_floor(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	feed(st, &s, 0, 60, 1, MIB, 0);
	T_EQ_I64(feed(st, &s, 60, 61, 1, 40 * MIB, 0), 0); /* 14 + 40 = 54 MiB */
	T_EQ_I64(feed(st, &s, 61, 62, 1, 40 * MIB, 0), 1); /* 13 + 80 = 93 MiB: 6.2 × the usual */
	T_EQ_U64(s.got[0].value, 93 * MIB);
	T_EQ_I64(s.got[0].ratio10, 62);
	T_ASSERT(s.got[0].severe);

	/* a device that is almost idle: its usual counts as 4 MiB */
	feed(st, &s, 0, 60, 2, KIB, 0);
	T_EQ_I64(feed(st, &s, 60, 62, 2, 30 * MIB, 0), 0); /* 60 MiB */
	T_EQ_I64(feed(st, &s, 62, 63, 2, 30 * MIB, 0), 1); /* 90 MiB + 12 KiB */
	T_EQ_U64(s.got[1].value, 90 * MIB + 12 * KIB);
	T_EQ_I64(s.got[1].ratio10, 225); /* against 4 MiB, not 15 KiB */
	T_ASSERT(s.got[1].severe);
	rl_anomaly_free(st);
}

static void upload(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	T_EQ_I64(feed(st, &s, 0, 29, 3, MIB, MIB), 0); /* 29 MiB sent */
	T_EQ_I64(feed(st, &s, 29, 30, 3, MIB, MIB), 1);
	T_EQ_I64(s.got[0].kind, RL_ANOMALY_UPLOAD);
	T_EQ_U64(s.got[0].value, 30 * MIB);
	T_EQ_I64(s.got[0].share, 50);
	T_ASSERT(!s.got[0].severe);
	T_EQ_I64(feed(st, &s, 30, 60, 3, MIB, MIB), 0); /* cooldown */

	/* 60 MiB sent, but only 10 % of its traffic */
	T_EQ_I64(feed(st, &s, 0, 60, 4, 9 * MIB, MIB), 0);

	/* 250 MiB in one minute */
	T_EQ_I64(one(st, &s, rec(0, 5, MIB, 250 * MIB, 0)), 1);
	T_EQ_U64(s.got[1].value, 250 * MIB);
	T_EQ_I64(s.got[1].share, 99);
	T_ASSERT(s.got[1].severe);
	rl_anomaly_free(st);
}

static void conns(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	T_EQ_I64(one(st, &s, rec(0, 7, 0, 0, 149)), 0);
	T_EQ_I64(one(st, &s, rec(1, 7, 0, 0, 150)), 1);
	T_EQ_I64(s.got[0].kind, RL_ANOMALY_CONNS);
	T_EQ_U64(s.got[0].value, 150);
	T_ASSERT(!s.got[0].severe);
	T_EQ_I64(one(st, &s, rec(2, 7, 0, 0, 400)), 0);  /* cooldown */
	T_EQ_I64(one(st, &s, rec(60, 7, 0, 0, 400)), 0); /* 59 minutes later */
	T_EQ_I64(one(st, &s, rec(61, 7, 0, 0, 400)), 1);
	T_EQ_U64(s.got[1].value, 400);

	/* the cooldown read back from the event log after a restart: an alert at the end of minute 9 */
	rl_anomaly_mark(st, 8, RL_ANOMALY_CONNS, T0 + 10 * 60);
	T_EQ_I64(one(st, &s, rec(30, 8, 0, 0, 200)), 0);
	T_EQ_I64(one(st, &s, rec(68, 8, 0, 0, 200)), 0);
	T_EQ_I64(one(st, &s, rec(69, 8, 0, 0, 200)), 1);
	rl_anomaly_free(st);
}

static void priming_only_learns(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	for (int m = 0; m < 60; m++) {
		rl_rec r = rec(m, 1, MIB, 0, 300);
		rl_anomaly_feed(st, &r, NULL, NULL);
	}
	/* nothing was reported while priming, so nothing is cooling down either */
	T_EQ_I64(one(st, &s, rec(60, 1, MIB, 0, 300)), 1);
	T_EQ_I64(s.got[0].kind, RL_ANOMALY_CONNS);
	rl_anomaly_free(st);
}

static void ignored(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	const uint16_t pseudo[] = { RL_DEV_UNKNOWN, RL_DEV_ROUTER, RL_DEV_WAN };
	for (size_t i = 0; i < sizeof(pseudo) / sizeof(pseudo[0]); i++)
		T_EQ_I64(one(st, &s, rec(0, pseudo[i], 0, 300 * MIB, 1000)), 0);
	rl_rec lan = rec(0, 1, 0, 300 * MIB, 1000);
	lan.cls = RL_CLASS_LAN;
	T_EQ_I64(one(st, &s, lan), 0);
	T_EQ_U64(rl_anomaly_bytes(st), 0); /* nothing kept for them */
	rl_anomaly_free(st);
}

static void same_minute_and_gaps(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	/* the minute flushed before a shutdown comes again after the restart: the two add up */
	T_EQ_I64(one(st, &s, rec(0, 9, 0, 20 * MIB, 0)), 0);
	T_EQ_I64(one(st, &s, rec(0, 9, 0, 15 * MIB, 0)), 1);
	T_EQ_U64(s.got[0].value, 35 * MIB);

	/* minutes without a record are empty: an upload more than an hour ago no longer counts */
	T_EQ_I64(one(st, &s, rec(0, 10, 0, 29 * MIB, 0)), 0);
	T_EQ_I64(one(st, &s, rec(61, 10, 0, 2 * MIB, 0)), 0);
	/* a record older than the ring is dropped */
	T_EQ_I64(one(st, &s, rec(1, 10, 0, 100 * MIB, 0)), 0);
	rl_anomaly_free(st);
}

static void reset_and_memory(void)
{
	rl_anomaly_state *st = rl_anomaly_new();
	sink s = { 0 };
	for (int dev = 0; dev < 256; dev++)
		one(st, &s, rec(0, (uint16_t)dev, MIB, MIB, 0));
	size_t bytes = rl_anomaly_bytes(st);
	T_ASSERT(bytes >= 256 * 480);                    /* two rings of 60 minutes */
	T_ASSERT(bytes <= 256 * (512 + sizeof(void *))); /* ~504 bytes a device plus its pointer */
	rl_anomaly_reset(st);
	T_EQ_U64(rl_anomaly_bytes(st), 0);

	/* forgotten, the cooldowns too */
	T_EQ_I64(one(st, &s, rec(0, 1, 0, 0, 200)), 1);
	rl_anomaly_reset(st);
	T_EQ_I64(one(st, &s, rec(1, 1, 0, 0, 200)), 1);
	rl_anomaly_free(st);
}

static void event_types(void)
{
	T_EQ_I64(rl_anomaly_event(RL_ANOMALY_SPIKE), RL_EV_TRAFFIC_SPIKE);
	T_EQ_I64(rl_anomaly_event(RL_ANOMALY_UPLOAD), RL_EV_UPLOAD_HIGH);
	T_EQ_I64(rl_anomaly_event(RL_ANOMALY_CONNS), RL_EV_CONNS_HIGH);
	T_EQ_I64(rl_anomaly_kind_of(RL_EV_TRAFFIC_SPIKE), RL_ANOMALY_SPIKE);
	T_EQ_I64(rl_anomaly_kind_of(RL_EV_UPLOAD_HIGH), RL_ANOMALY_UPLOAD);
	T_EQ_I64(rl_anomaly_kind_of(RL_EV_CONNS_HIGH), RL_ANOMALY_CONNS);
	T_EQ_I64(rl_anomaly_kind_of(RL_EV_WAN_UP), -1);
}

int main(void)
{
	T_RUN(spike);
	T_RUN(spike_needs_history);
	T_RUN(spike_severe_and_floor);
	T_RUN(upload);
	T_RUN(conns);
	T_RUN(priming_only_learns);
	T_RUN(ignored);
	T_RUN(same_minute_and_gaps);
	T_RUN(reset_and_memory);
	T_RUN(event_types);
	T_DONE();
}
