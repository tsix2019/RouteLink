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

int main(void)
{
	T_RUN(record_format);
	T_RUN(picking);
	T_DONE();
}
