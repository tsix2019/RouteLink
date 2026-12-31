#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "core/util.h"
#include "core/wanaddr.h"

#define REC RL_SERIES_REC_SIZE

static const uint8_t NO_V4[4];

static bool has_v4(const rl_wanaddr_snap *s)
{
	return memcmp(s->v4, NO_V4, sizeof(NO_V4)) != 0;
}

void rl_wanaddr_set_v4(rl_wanaddr_snap *s, const rl_ip *ip, bool replace)
{
	if (ip->family != 4 || !memcmp(ip->a, NO_V4, sizeof(NO_V4)) || (has_v4(s) && !replace))
		return;
	memcpy(s->v4, ip->a, 4);
}

void rl_wanaddr_offer_prefix(rl_wanaddr_snap *s, const rl_ip *net, uint8_t len)
{
	/* global unicast only: not unique local, link-local and the like */
	if (net->family != 6 || (net->a[0] & 0xe0) != 0x20 || len == 0 || len > 128 || len <= s->plen)
		return;
	s->plen = len;
	for (int i = 0; i < 16; i++) {
		int bits = (int)len - 8 * i;
		s->prefix[i] = bits >= 8 ? net->a[i] : bits > 0 ? (uint8_t)(net->a[i] & (0xff << (8 - bits))) : 0;
	}
}

bool rl_wanaddr_snap_empty(const rl_wanaddr_snap *s)
{
	return !has_v4(s) && !s->plen;
}

bool rl_wanaddr_snap_eq(const rl_wanaddr_snap *a, const rl_wanaddr_snap *b)
{
	return !memcmp(a->v4, b->v4, 4) && a->plen == b->plen && !memcmp(a->prefix, b->prefix, 16);
}

void rl_wanaddr_encode(uint8_t rec[REC], int64_t ts, rl_wanaddr_reason reason, const rl_wanaddr_snap *s)
{
	memset(rec, 0, REC);
	rl_le_put32(rec, (uint32_t)ts);
	rec[4] = (uint8_t)reason;
	rec[5] = s->plen;
	memcpy(rec + 8, s->v4, 4);
	memcpy(rec + 12, s->prefix, 16);
}

bool rl_wanaddr_decode(const uint8_t rec[REC], int64_t *ts, rl_wanaddr_reason *reason, rl_wanaddr_snap *s)
{
	if (rec[4] < RL_WANADDR_REDIAL || rec[4] > RL_WANADDR_INITIAL || rec[5] > 128)
		return false;
	*ts = rl_series_ts(rec);
	*reason = (rl_wanaddr_reason)rec[4];
	memset(s, 0, sizeof(*s));
	memcpy(s->v4, rec + 8, 4);
	s->plen = rec[5];
	if (s->plen)
		memcpy(s->prefix, rec + 12, 16);
	return true;
}

const char *rl_wanaddr_reason_name(rl_wanaddr_reason r)
{
	switch (r) {
	case RL_WANADDR_REDIAL:
		return "redial";
	case RL_WANADDR_INITIAL:
		return "initial";
	default:
		return "changed";
	}
}

void rl_wanaddr_format(const rl_wanaddr_snap *s, char v4[RL_IP_STRLEN], char prefix[RL_WANADDR_PREFIX_STRLEN])
{
	rl_ip ip;
	v4[0] = prefix[0] = '\0';
	if (has_v4(s)) {
		memset(&ip, 0, sizeof(ip));
		ip.family = 4;
		memcpy(ip.a, s->v4, 4);
		rl_ip_format(&ip, v4);
	}
	if (s->plen) {
		char net[RL_IP_STRLEN];
		rl_ip_from_v6(s->prefix, &ip);
		rl_ip_format(&ip, net);
		snprintf(prefix, RL_WANADDR_PREFIX_STRLEN, "%s/%u", net, (unsigned)s->plen);
	}
}

/* ---- deciding what is recorded ---- */

#define UP_UNKNOWN INT64_MIN

void rl_wanaddr_init(rl_wanaddr *w)
{
	memset(w, 0, sizeof(*w));
	w->up_at = UP_UNKNOWN;
}

void rl_wanaddr_up(rl_wanaddr *w, int64_t now)
{
	w->up_at = now;
	w->up_fresh = true;
}

/* s with its missing parts taken from the held change, else the last record (often missing for a while in a redial). */
static void merge(const rl_wanaddr *w, const rl_wanaddr_snap *s, rl_wanaddr_snap *out)
{
	const rl_wanaddr_snap *from = w->held ? &w->pending : &w->last;
	*out = *s;
	if (!w->held && !w->have_last)
		return;
	if (!has_v4(out))
		memcpy(out->v4, from->v4, 4);
	if (!out->plen) {
		out->plen = from->plen;
		memcpy(out->prefix, from->prefix, 16);
	}
}

bool rl_wanaddr_observe(rl_wanaddr *w, const rl_wanaddr_snap *s, int64_t now, uint8_t rec[REC])
{
	if (!rl_wanaddr_snap_empty(s)) {
		rl_wanaddr_snap m;
		if (w->up_at == UP_UNKNOWN)
			w->up_at = now; /* the daemon just started: what changed meanwhile most likely came with a redial */
		merge(w, s, &m);
		bool same = w->have_last && rl_wanaddr_snap_eq(&m, &w->last);
		if (w->held) {
			w->pending = m;
			if (same)
				w->held = false; /* back to the recorded addresses */
		} else if (!same) {
			w->held = true;
			w->pending = m;
			w->held_ts = now;
			w->held_until = now + RL_WANADDR_SETTLE;
			if (!w->have_last)
				w->held_reason = RL_WANADDR_INITIAL;
			else if (now >= w->up_at && (w->up_fresh || now - w->up_at <= RL_WANADDR_SETTLE))
				w->held_reason = RL_WANADDR_REDIAL;
			else
				w->held_reason = RL_WANADDR_CHANGED;
		}
		w->up_fresh = false; /* the first addresses after the ifup are compared now */
	}
	return rl_wanaddr_tick(w, now, rec);
}

/* Due once the settle time is over; also when the clock went back far enough that it would never be. */
static bool hold_over(const rl_wanaddr *w, int64_t now)
{
	return now >= w->held_until || w->held_until - now > RL_WANADDR_SETTLE;
}

bool rl_wanaddr_tick(rl_wanaddr *w, int64_t now, uint8_t rec[REC])
{
	return w->held && hold_over(w, now) && rl_wanaddr_flush(w, rec);
}

bool rl_wanaddr_flush(rl_wanaddr *w, uint8_t rec[REC])
{
	if (!w->held)
		return false;
	rl_wanaddr_encode(rec, w->held_ts, w->held_reason, &w->pending);
	w->last = w->pending;
	w->have_last = true;
	w->held = false;
	return true;
}

int64_t rl_wanaddr_due_in(const rl_wanaddr *w, int64_t now)
{
	if (!w->held)
		return -1;
	return hold_over(w, now) ? 0 : w->held_until - now;
}

/* ---- restart and query ---- */

typedef struct {
	uint8_t rec[REC];
	bool found;
} last_ctx;

static bool last_cb(const uint8_t *rec, void *ctx)
{
	last_ctx *l = ctx;
	memcpy(l->rec, rec, REC);
	l->found = true;
	return true;
}

int rl_wanaddr_load(rl_wanaddr *w, rl_series *s)
{
	int64_t newest = rl_series_newest(s), ts;
	last_ctx l = { .found = false };
	rl_wanaddr_reason reason;
	rl_wanaddr_snap snap;
	if (newest == INT64_MIN)
		return 0;
	rl_series_scan(s, newest, newest + 1, last_cb, &l);
	if (!l.found || !rl_wanaddr_decode(l.rec, &ts, &reason, &snap))
		return 0;
	w->last = snap;
	w->have_last = true;
	return 1;
}

typedef struct {
	rl_wanaddr_item *ring; /* the newest RL_WANADDRQ_MAX_ITEMS so far */
	size_t n, next;
} query_ctx;

static bool query_cb(const uint8_t *rec, void *ctx)
{
	query_ctx *q = ctx;
	rl_wanaddr_item it;
	if (!rl_wanaddr_decode(rec, &it.ts, &it.reason, &it.addr))
		return true;
	q->ring[q->next] = it;
	q->next = (q->next + 1) % RL_WANADDRQ_MAX_ITEMS;
	if (q->n < RL_WANADDRQ_MAX_ITEMS)
		q->n++;
	return true;
}

int rl_wanaddr_query(rl_series *s, int64_t start, int64_t end, rl_wanaddr_list *out)
{
	out->n = 0;
	out->items = NULL;
	if (!rl_range_ok(start, end, RL_WANADDRQ_MAX_RANGE))
		return -1;
	if (!s)
		return 0;
	query_ctx q = { .ring = calloc(RL_WANADDRQ_MAX_ITEMS, sizeof(rl_wanaddr_item)) };
	if (!q.ring)
		abort();
	if (rl_series_scan(s, start, end, query_cb, &q) != 0) {
		free(q.ring);
		return -2;
	}
	out->items = malloc((q.n ? q.n : 1) * sizeof(rl_wanaddr_item));
	if (!out->items)
		abort();
	/* newest first: back from the slot before next */
	for (size_t i = 0; i < q.n; i++)
		out->items[i] = q.ring[(q.next + RL_WANADDRQ_MAX_ITEMS - 1 - i) % RL_WANADDRQ_MAX_ITEMS];
	out->n = q.n;
	free(q.ring);
	return 0;
}

void rl_wanaddr_list_free(rl_wanaddr_list *l)
{
	free(l->items);
	l->items = NULL;
	l->n = 0;
}
