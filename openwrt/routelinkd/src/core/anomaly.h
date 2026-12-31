/*
 * Traffic anomalies per device: a spike over 15 minutes against the device's usual 15 minutes, sustained
 * upload over an hour, many concurrent connections (thresholds from homelab-os). Pure: fed with the closed
 * minute records of the internet class; the daemon turns what comes out into events and push notices.
 *
 * Memory: about 504 bytes for every device that had internet traffic (two 60-minute rings in KiB, the moving
 * average, the segments seen, the last alert of each kind) plus a pointer per device index.
 */
#ifndef RL_ANOMALY_H
#define RL_ANOMALY_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "core/events.h"
#include "core/rec.h"

/* MB here are MiB, as in the push messages. */
#define RL_AN_RING 60                       /* minutes kept per device */
#define RL_AN_SEG 15                        /* minutes per segment */
#define RL_AN_AVG_SEGS 96                   /* weight of the moving average: 96 segments = 24 hours */
#define RL_AN_SPIKE_MIN (80ull << 20)       /* bytes in 15 minutes */
#define RL_AN_SPIKE_FLOOR (4ull << 20)      /* the usual 15 minutes count as at least this */
#define RL_AN_SPIKE_SEGS 4                  /* segments seen before spikes are judged */
#define RL_AN_SPIKE_RATIO10 35              /* × 3.5 */
#define RL_AN_SPIKE_SEVERE_RATIO10 60       /* × 6 */
#define RL_AN_SPIKE_SEVERE (500ull << 20)
#define RL_AN_UP_MIN (30ull << 20)          /* bytes sent in 60 minutes */
#define RL_AN_UP_SHARE 45                   /* percent of all bytes */
#define RL_AN_UP_SEVERE (200ull << 20)
#define RL_AN_CONNS 150
#define RL_AN_COOLDOWN 60                   /* minutes between two alerts of a kind for a device */
#define RL_AN_PRIME_SEC (6 * 3600)          /* stored minutes read when the detector starts */

typedef enum { RL_ANOMALY_SPIKE, RL_ANOMALY_UPLOAD, RL_ANOMALY_CONNS, RL_ANOMALY_KINDS } rl_anomaly_kind;

typedef struct {
	rl_anomaly_kind kind;
	uint16_t dev;
	int64_t ts;       /* end of the minute that set it off */
	uint64_t value;   /* spike: bytes in 15 min; upload: bytes sent in 60 min; conns: connections */
	uint32_t ratio10; /* spike: value over the usual 15 minutes, × 10 */
	uint32_t share;   /* upload: percent of the hour's bytes that went up */
	bool severe;
} rl_anomaly;

typedef struct rl_anomaly_state rl_anomaly_state;
typedef void (*rl_anomaly_cb)(const rl_anomaly *a, void *ctx);

rl_anomaly_state *rl_anomaly_new(void);
void rl_anomaly_free(rl_anomaly_state *s);
/* Forgets every device (traffic reset, clock jump, detection switched off). */
void rl_anomaly_reset(rl_anomaly_state *s);
/*
 * One closed minute record. Only internet-class records of real devices count (not the router itself,
 * unknown addresses or the WAN). A second record for a minute adds to it (the minute flushed before a
 * shutdown); records older than the ring are dropped. cb NULL: only learns (priming from stored minutes).
 */
void rl_anomaly_feed(rl_anomaly_state *s, const rl_rec *r, rl_anomaly_cb cb, void *ctx);
/* An alert of kind k for dev went out at ts (read back from the event log): its cooldown applies. */
void rl_anomaly_mark(rl_anomaly_state *s, uint16_t dev, rl_anomaly_kind k, int64_t ts);
/* Heap bytes held. */
size_t rl_anomaly_bytes(const rl_anomaly_state *s);

rl_event_type rl_anomaly_event(rl_anomaly_kind k);
/* The kind of an anomaly event type, or -1. */
int rl_anomaly_kind_of(rl_event_type t);

#endif
