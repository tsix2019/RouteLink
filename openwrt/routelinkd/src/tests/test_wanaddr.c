#include <stdlib.h>
#include <unistd.h>

#include "t.h"

#include "core/wanaddr.h"

#define T0 1700000000

/* A snapshot from strings (NULL: that part missing). */
static rl_wanaddr_snap snap(const char *v4, const char *prefix, int len)
{
	rl_wanaddr_snap s;
	rl_ip ip;
	memset(&s, 0, sizeof(s));
	if (v4 && rl_ip_parse(v4, &ip))
		rl_wanaddr_set_v4(&s, &ip, false);
	if (prefix && rl_ip_parse(prefix, &ip))
		rl_wanaddr_offer_prefix(&s, &ip, (uint8_t)len);
	return s;
}

/* "ts reason ipv4 prefix" of a record, "-" for a missing part, "bad" when it does not decode. */
static void fmt(const uint8_t rec[RL_SERIES_REC_SIZE], char *out, size_t size)
{
	int64_t ts;
	rl_wanaddr_reason reason;
	rl_wanaddr_snap s;
	char v4[RL_IP_STRLEN], prefix[RL_WANADDR_PREFIX_STRLEN];
	if (!rl_wanaddr_decode(rec, &ts, &reason, &s)) {
		snprintf(out, size, "bad");
		return;
	}
	rl_wanaddr_format(&s, v4, prefix);
	snprintf(out, size, "%lld %s %s %s", (long long)ts, rl_wanaddr_reason_name(reason), v4[0] ? v4 : "-",
		 prefix[0] ? prefix : "-");
}

static void record_format(void)
{
	uint8_t rec[RL_SERIES_REC_SIZE];
	char buf[160];
	rl_wanaddr_snap s = snap("203.0.113.45", "2001:db8:1::", 56);
	rl_wanaddr_encode(rec, T0, RL_WANADDR_REDIAL, &s);
	T_EQ_U64(rl_le_get32(rec), T0);
	T_EQ_U64(rec[4], 1);
	T_EQ_U64(rec[5], 56);
	T_EQ_U64(rec[6] | rec[7], 0);
	T_EQ_U64(rec[8], 203); /* network order */
	T_EQ_U64(rec[11], 45);
	T_EQ_U64(rec[12], 0x20);
	T_EQ_U64(rec[13], 0x01);
	T_EQ_U64(rec[28] | rec[29] | rec[30] | rec[31], 0);
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "1700000000 redial 203.0.113.45 2001:db8:1::/56");

	rl_wanaddr_snap none = snap(NULL, NULL, 0);
	rl_wanaddr_encode(rec, 5, RL_WANADDR_CHANGED, &none);
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "5 changed - -");
	/* a damaged record: unknown reason, impossible prefix length */
	rec[4] = 9;
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "bad");
	rec[4] = RL_WANADDR_CHANGED;
	rec[5] = 129;
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "bad");
	T_EQ_STR(rl_wanaddr_reason_name(RL_WANADDR_INITIAL), "initial");
}

static void picking(void)
{
	rl_wanaddr_snap s;
	rl_ip ip;
	char v4[RL_IP_STRLEN], prefix[RL_WANADDR_PREFIX_STRLEN];
	memset(&s, 0, sizeof(s));
	T_ASSERT(rl_wanaddr_snap_empty(&s));
	/* not public: unique local, link-local, an IPv4 network */
	rl_ip_parse("fd00:1::", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 48);
	rl_ip_parse("fe80::", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 64);
	rl_ip_parse("203.0.113.0", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 24);
	T_EQ_U64(s.plen, 0);
	/* the first of equal length stays, a longer one replaces it, host bits are cleared */
	rl_ip_parse("2001:db8:1::", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 56);
	rl_ip_parse("2001:db8:2::", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 56);
	rl_wanaddr_format(&s, v4, prefix);
	T_EQ_STR(prefix, "2001:db8:1::/56");
	rl_ip_parse("2001:db8:5:ff12::1", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 60);
	rl_wanaddr_format(&s, v4, prefix);
	T_EQ_STR(prefix, "2001:db8:5:ff10::/60");
	rl_ip_parse("2001:db8:6::", &ip);
	rl_wanaddr_offer_prefix(&s, &ip, 129);
	T_EQ_U64(s.plen, 60);
	T_EQ_STR(v4, "");
	/* IPv4: the first one unless replaced; IPv6 and 0.0.0.0 are ignored */
	rl_ip_parse("203.0.113.45", &ip);
	rl_wanaddr_set_v4(&s, &ip, false);
	rl_ip_parse("198.51.100.7", &ip);
	rl_wanaddr_set_v4(&s, &ip, false);
	rl_wanaddr_format(&s, v4, prefix);
	T_EQ_STR(v4, "203.0.113.45");
	rl_wanaddr_set_v4(&s, &ip, true);
	rl_ip_parse("0.0.0.0", &ip);
	rl_wanaddr_set_v4(&s, &ip, true);
	rl_ip_parse("2001:db8::1", &ip);
	rl_wanaddr_set_v4(&s, &ip, true);
	rl_wanaddr_format(&s, v4, prefix);
	T_EQ_STR(v4, "198.51.100.7");
	T_ASSERT(!rl_wanaddr_snap_empty(&s));
	T_ASSERT(rl_wanaddr_snap_eq(&s, &s));
	rl_wanaddr_snap other = s;
	other.prefix[7] ^= 0x10;
	T_ASSERT(!rl_wanaddr_snap_eq(&s, &other));
}

static void first_record(void)
{
	rl_wanaddr w;
	uint8_t rec[RL_SERIES_REC_SIZE];
	char buf[160];
	rl_wanaddr_init(&w);
	rl_wanaddr_snap none = snap(NULL, NULL, 0);
	T_ASSERT(!rl_wanaddr_observe(&w, &none, T0, rec)); /* the WAN is not up yet */
	T_EQ_I64(rl_wanaddr_due_in(&w, T0), -1);
	rl_wanaddr_snap a = snap("203.0.113.45", NULL, 0);
	T_ASSERT(!rl_wanaddr_observe(&w, &a, T0 + 5, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 5), RL_WANADDR_SETTLE);
	/* the prefix follows within the settle time: one record with both */
	rl_wanaddr_snap ab = snap("203.0.113.45", "2001:db8:1::", 56);
	T_ASSERT(!rl_wanaddr_observe(&w, &ab, T0 + 20, rec));
	T_ASSERT(!rl_wanaddr_tick(&w, T0 + 5 + RL_WANADDR_SETTLE - 1, rec));
	T_ASSERT(rl_wanaddr_tick(&w, T0 + 5 + RL_WANADDR_SETTLE, rec));
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "1700000005 initial 203.0.113.45 2001:db8:1::/56");
	T_ASSERT(!rl_wanaddr_observe(&w, &ab, T0 + 200, rec)); /* unchanged */
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 200), -1);
}

/* A tracker whose last record holds 203.0.113.45 and 2001:db8:1::/56, first looked at T0. */
static void seeded(rl_wanaddr *w)
{
	uint8_t rec[RL_SERIES_REC_SIZE];
	rl_wanaddr_snap ab = snap("203.0.113.45", "2001:db8:1::", 56);
	rl_wanaddr_init(w);
	rl_wanaddr_observe(w, &ab, T0, rec);
	T_ASSERT(rl_wanaddr_flush(w, rec));
}

static void reasons(void)
{
	rl_wanaddr w;
	uint8_t rec[RL_SERIES_REC_SIZE];
	char buf[160];
	seeded(&w);
	/* a redial: the IPv4 comes first, the prefix is missing for a while, then a new one arrives */
	rl_wanaddr_up(&w, T0 + 1000);
	rl_wanaddr_snap c = snap("198.51.100.7", NULL, 0);
	T_ASSERT(!rl_wanaddr_observe(&w, &c, T0 + 1001, rec));
	rl_wanaddr_snap cd = snap("198.51.100.7", "2001:db8:2::", 56);
	T_ASSERT(!rl_wanaddr_observe(&w, &cd, T0 + 1010, rec));
	T_ASSERT(rl_wanaddr_observe(&w, &cd, T0 + 1001 + RL_WANADDR_SETTLE, rec));
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "1700001001 redial 198.51.100.7 2001:db8:2::/56");
	/* the prefix goes missing (DHCPv6 not back yet): not a change */
	T_ASSERT(!rl_wanaddr_observe(&w, &c, T0 + 2000, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 2000), -1);
	/* the IPv4 goes missing (only IPv6 is back): not a change either */
	rl_wanaddr_snap d = snap(NULL, "2001:db8:2::", 56);
	T_ASSERT(!rl_wanaddr_observe(&w, &d, T0 + 2100, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 2100), -1);
	/* a new prefix hours after the WAN came up */
	rl_wanaddr_snap ce = snap("198.51.100.7", "2001:db8:3::", 56);
	T_ASSERT(!rl_wanaddr_observe(&w, &ce, T0 + 9000, rec));
	T_ASSERT(rl_wanaddr_tick(&w, T0 + 9000 + RL_WANADDR_SETTLE, rec));
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "1700009000 changed 198.51.100.7 2001:db8:3::/56");
}

static void flaps_and_downs(void)
{
	rl_wanaddr w;
	uint8_t rec[RL_SERIES_REC_SIZE];
	char buf[160];
	seeded(&w);
	rl_wanaddr_snap ab = snap("203.0.113.45", "2001:db8:1::", 56);
	rl_wanaddr_snap c = snap("198.51.100.7", "2001:db8:1::", 56);
	T_ASSERT(!rl_wanaddr_observe(&w, &c, T0 + 500, rec));
	/* back to the recorded addresses within the settle time: nothing is written */
	T_ASSERT(!rl_wanaddr_observe(&w, &ab, T0 + 510, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 510), -1);
	T_ASSERT(!rl_wanaddr_tick(&w, T0 + 600, rec));
	/* a change still settling when the WAN goes down is written at once */
	T_ASSERT(!rl_wanaddr_observe(&w, &c, T0 + 700, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 700 + RL_WANADDR_SETTLE + 5), 0);
	T_ASSERT(rl_wanaddr_flush(&w, rec));
	fmt(rec, buf, sizeof(buf));
	T_EQ_STR(buf, "1700000700 changed 198.51.100.7 2001:db8:1::/56");
	T_ASSERT(!rl_wanaddr_flush(&w, rec));
	T_EQ_I64(rl_wanaddr_due_in(&w, T0 + 800), -1);
}

int main(void)
{
	T_RUN(record_format);
	T_RUN(picking);
	T_RUN(first_record);
	T_RUN(reasons);
	T_RUN(flaps_and_downs);
	T_DONE();
}
