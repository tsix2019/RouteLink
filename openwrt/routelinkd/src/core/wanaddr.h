/*
 * WAN address history (docs/superpowers/plans/2026-12-30-homelab-f-wan-addresses.md): the router's public
 * IPv4 address and delegated IPv6 prefix, one 32-byte core/series record (file wan_addr) per change. Pure
 * logic: picking the addresses out of netifd's interfaces, deciding when a change is recorded and why, the
 * record format, restart recovery and the `wan_addresses` query.
 *
 * Record: ts u32 LE | reason u8 | prefix length u8 (0 = none) | 2 reserved | IPv4 in network order
 * (0.0.0.0 = none) | IPv6 prefix, host bits zero | 4 reserved.
 */
#ifndef RL_WANADDR_H
#define RL_WANADDR_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "core/addr.h"
#include "core/series.h"

#define RL_WANADDR_KIND 0x5701
#define RL_WANADDR_KEEP_DAYS 365
/* A change waits this long for the rest of it: after a redial the prefix often comes seconds after the IPv4. */
#define RL_WANADDR_SETTLE 60
#define RL_WANADDRQ_MAX_ITEMS 1000
#define RL_WANADDRQ_MAX_RANGE (10LL * 366 * 86400)
#define RL_WANADDR_PREFIX_STRLEN (RL_IP_STRLEN + 12)

typedef enum {
	RL_WANADDR_REDIAL = 1,  /* first seen within RL_WANADDR_SETTLE of the WAN coming up */
	RL_WANADDR_CHANGED = 2, /* while the WAN stayed up */
	RL_WANADDR_INITIAL = 3, /* the first record of an empty history: not a change */
} rl_wanaddr_reason;

typedef struct {
	uint8_t v4[4];      /* network order, 0.0.0.0 = none */
	uint8_t plen;       /* 0 = no prefix */
	uint8_t prefix[16]; /* host bits zero */
} rl_wanaddr_snap;

/* ---- picking the addresses ---- */

/* Takes an IPv4 address unless one is set and replace is false; other families and 0.0.0.0 are ignored. */
void rl_wanaddr_set_v4(rl_wanaddr_snap *s, const rl_ip *ip, bool replace);
/* Offers a delegated prefix: global unicast (2000::/3) only; the longest wins, the first among equals. */
void rl_wanaddr_offer_prefix(rl_wanaddr_snap *s, const rl_ip *net, uint8_t len);
bool rl_wanaddr_snap_empty(const rl_wanaddr_snap *s);
bool rl_wanaddr_snap_eq(const rl_wanaddr_snap *a, const rl_wanaddr_snap *b);

/* ---- deciding what is recorded ---- */

typedef struct {
	rl_wanaddr_snap last; /* the newest record (zero before the first) */
	bool have_last;
	int64_t up_at; /* the WAN's latest ifup, or the first look at the addresses; INT64_MIN before either */
	bool up_fresh; /* an ifup arrived and no addresses were compared since: a change then is a redial */
	bool held;     /* a change waits until held_until */
	rl_wanaddr_snap pending;
	int64_t held_ts, held_until;
	rl_wanaddr_reason held_reason;
} rl_wanaddr;

void rl_wanaddr_init(rl_wanaddr *w);
/*
 * netifd's ifup of the WAN interface: changes seen in the next RL_WANADDR_SETTLE s, and the first change seen after
 * it however late (the clock may jump after a reboot), come from a redial.
 */
void rl_wanaddr_up(rl_wanaddr *w, int64_t now);
/*
 * The addresses netifd reports now (all zero while the WAN is down). A missing IPv4 or prefix keeps the last
 * one. A change is held for RL_WANADDR_SETTLE s and recorded with the addresses at the end, at the time it
 * was first seen; going back to the recorded addresses in that time drops it. True when rec holds a record to
 * append.
 */
bool rl_wanaddr_observe(rl_wanaddr *w, const rl_wanaddr_snap *s, int64_t now, uint8_t rec[RL_SERIES_REC_SIZE]);
/* The held change once its settle time is over. */
bool rl_wanaddr_tick(rl_wanaddr *w, int64_t now, uint8_t rec[RL_SERIES_REC_SIZE]);
/* The held change right away (the WAN went down, shutdown, another data directory). */
bool rl_wanaddr_flush(rl_wanaddr *w, uint8_t rec[RL_SERIES_REC_SIZE]);
/* Seconds until the held change is due (0 when it is), -1 when nothing is held. */
int64_t rl_wanaddr_due_in(const rl_wanaddr *w, int64_t now);

/* ---- records ---- */

void rl_wanaddr_encode(uint8_t rec[RL_SERIES_REC_SIZE], int64_t ts, rl_wanaddr_reason reason, const rl_wanaddr_snap *s);
/* False for an unknown reason or a prefix longer than 128 (a damaged record). */
bool rl_wanaddr_decode(const uint8_t rec[RL_SERIES_REC_SIZE], int64_t *ts, rl_wanaddr_reason *reason, rl_wanaddr_snap *s);
/* "redial", "changed" or "initial". */
const char *rl_wanaddr_reason_name(rl_wanaddr_reason r);
/* "203.0.113.45" and "2001:db8:1::/56"; "" for a missing part. */
void rl_wanaddr_format(const rl_wanaddr_snap *s, char v4[RL_IP_STRLEN], char prefix[RL_WANADDR_PREFIX_STRLEN]);

/* ---- restart and query ---- */

/* Seeds the tracker with the newest record of s (after a restart). 1 when there was one, else 0. */
int rl_wanaddr_load(rl_wanaddr *w, rl_series *s);

typedef struct {
	int64_t ts;
	rl_wanaddr_reason reason;
	rl_wanaddr_snap addr;
} rl_wanaddr_item;

typedef struct {
	size_t n;
	rl_wanaddr_item *items; /* newest first, at most RL_WANADDRQ_MAX_ITEMS */
} rl_wanaddr_list;

/*
 * Records with start <= ts < end (disk and pending), newest first. s may be NULL (nothing recorded yet).
 * 0; -1 for an invalid range (rl_range_ok, RL_WANADDRQ_MAX_RANGE); -2 when the file cannot be read.
 */
int rl_wanaddr_query(rl_series *s, int64_t start, int64_t end, rl_wanaddr_list *out);
void rl_wanaddr_list_free(rl_wanaddr_list *l);

#endif
