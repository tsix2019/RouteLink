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
