# -*- coding: utf-8 -*-
"""Build echos/data/seed-albums.json.

Inputs (read-only):
  E:\\DSH\\Workspace\\ART\\_recon\\albums\\<id>.json   raw NetEase album payloads
  E:\\DSH\\Workspace\\ART\\assets\\covers\\<id>.jpg    original covers (existence check)
Output:
  E:\\DSH\\Workspace\\ART\\echos\\data\\seed-albums.json

Track data (ids, names, no, dt, artists) and artist ids are taken verbatim from
the raw NetEase JSON. Descriptions, tags and palettes are hand-curated below.
"""
import json
import os
import sys
import datetime

ROOT = r"E:\DSH\Workspace\ART"
RAW = os.path.join(ROOT, "_recon", "albums")
OUT = os.path.join(ROOT, "echos", "data", "seed-albums.json")
COVER_SRC = os.path.join(ROOT, "assets", "covers")
COVER_WEB = os.path.join(ROOT, "echos", "assets", "covers")

ORDER = ["29748", "7608", "21286", "35297662", "15190", "38306", "37651016", "137576313", "153153518"]
TZ = datetime.timezone(datetime.timedelta(hours=8))

# ---------------------------------------------------------------------------
# Hand-curated metadata. Everything not listed here is derived from raw JSON.
# Palette names follow the curated shelf: light/dark rhythm, contrast-checked.
# ---------------------------------------------------------------------------
CURATION = {
    "29748": {
        "shortName": "浮躁",
        "description": "《浮躁》是王菲1996年发行的第13张大碟、第4张国语专辑，也是她音乐生涯中最圆满的一次艺术尝试。专辑10首作品中7首由王菲亲自创作，2首由Cocteau Twins谱写监制，另有1首纯鼓乐；张亚东首次监制全辑，窦唯参与其中3首。封面概念取自《论语》的“非礼勿视”“非礼勿言”。王菲以轻盈缥缈的吟唱和大量无词歌，成就了一张彻底表达个人音乐理解的概念专辑。",
        "tags": ["另类流行", "梦幻流行", "实验流行"],
        "palette": {
            "nameZh": "桃粉白日梦",
            "nameEn": "Peach Haze",
            "bg": "#E7C9C4",
            "text": "#221E1A",
            "accent": "#4F9E98",
            "alt": "#F0A28E",
            "glow": "rgba(240,162,142,0.45)",
            "swatch": ["#E7C9C4", "#4F9E98", "#F0A28E", "#2E2A26"],
        },
        "focal": "50% 50%",
    },
    "7608": {
        "shortName": "黑梦",
        "description": "窦唯在1992年离开了他所参加的第一个乐队，放弃看似成功的捷径，决定重新开始。《黑梦》中的歌曲大多于此时成型，与早期乐队作品相比，减少了浪漫欢娱，却强化了他对生活品质的呈现。他以实验性的技法将所有歌曲用音效连结在一起，像重新组合了生活中的片段梦境，每首歌都仿佛从梦中传来。强烈的“非现实”特性，正是这张专辑的创作基调，也让它在当时的华语乐坛显得极具开创性。",
        "tags": ["后朋克", "迷幻摇滚", "实验摇滚"],
        "palette": {
            "nameZh": "苔绿幻梦",
            "nameEn": "Moss Reverie",
            "bg": "#5D6B57",
            "text": "#F5F1E2",
            "accent": "#C9D2A8",
            "alt": "#26332A",
            "glow": "rgba(201,210,168,0.30)",
            "swatch": ["#5D6B57", "#7A8773", "#C9D2A8", "#22231F"],
        },
        "focal": "50% 52%",
    },
    "21286": {
        "shortName": "华丽的冒险",
        "description": "花的姿态三部曲第一部。陈绮贞第四张专辑《华丽的冒险》以月的盈满与腐朽为灵感，追寻生命中的爱与不朽。她号召数位顶尖且富热情的音乐人，采用流行唱片较少使用的乐团现场录音方式，在设备与隔音不比专业录音室的有限资源下完成作品，被音乐论坛杂志誉为“最佳录音典范”。专辑入围第17届金曲奖最佳专辑、最佳女演唱人，并获最佳专辑制作人、最佳MV导演奖。《旅行的意义》《太多》《腐朽》等曲目皆成经典。",
        "tags": ["独立流行", "民谣摇滚", "华语唱作"],
        "palette": {
            "nameZh": "蔚蓝冒险",
            "nameEn": "Azure Venture",
            "bg": "#34A9C8",
            "text": "#10262C",
            "accent": "#F2A13B",
            "alt": "#F6E3C5",
            "glow": "rgba(52,169,200,0.45)",
            "swatch": ["#34A9C8", "#8DC3D9", "#F2A13B", "#282A1B"],
        },
        "focal": "64% 44%",
    },
    "35297662": {
        "shortName": "async",
        "description": "日本传奇音乐人、作曲家坂本龙一于2017年发行录音室专辑《async》，这是他在咽喉癌康复之后的首张专辑。专辑的构思与录制均在纽约完成，灵感来自他对日常对象、雕塑和自然的感悟。这是坂本龙一阔别八年的原创专辑，由米兰唱片发行，以细碎而静谧的声响拼贴出对生命、时间与存在的凝视，也被视为他后期创作的重要转折。",
        "tags": ["氛围", "实验电子", "现代古典"],
        "palette": {
            "nameZh": "石膏静室",
            "nameEn": "Plaster Stillness",
            "bg": "#F0ECE1",
            "text": "#1E3A34",
            "accent": "#6E8A7F",
            "alt": "#B9C4BC",
            "glow": "rgba(110,138,127,0.35)",
            "swatch": ["#F0ECE1", "#A5B2AC", "#6A7E76", "#101B15"],
        },
        "focal": "50% 50%",
    },
    "15190": {
        "shortName": "黑色柳丁",
        "description": "两年半未有新作的陶喆，将十二首心血之作放进第三张专辑《黑色柳丁》。碟名取自台湾特有的水果柳丁，那是他的事业根据地。专辑以“爱与革命”为主旋律：同名曲用摇滚的沉重诠释失去爱的苍凉，《Angel》抚慰受伤的心灵，《Dear God》是对上苍的默祷，《讨厌红楼梦》反讽传统情爱，《宫保鸡丁》歌唱一无所有却付出全部的单纯爱情。陶喆包办词曲、编曲、演奏与和声，将摇滚、R&B、嘻哈、民谣与爵士熔于一炉。",
        "tags": ["节奏蓝调", "流行摇滚", "灵魂乐"],
        "palette": {
            "nameZh": "墨黑橘瞳",
            "nameEn": "Tangerine Gaze",
            "bg": "#1B1A17",
            "text": "#F5EFE2",
            "accent": "#F2A13B",
            "alt": "#8D847A",
            "glow": "rgba(242,161,59,0.35)",
            "swatch": ["#1B1A17", "#555351", "#8D847A", "#F2A13B"],
        },
        "focal": "50% 46%",
    },
    "38306": {
        "shortName": "万能青年旅店",
        "description": "唱片的录音棚就是排练室，更早以前它是董亚千家里的老宅，闷在年代久远的四层红砖楼房里。《万能青年旅店》是这支石家庄乐队的首张唱片，前后拖了近两年，各种自学试验、土法炼钢。90年代美式另类摇滚深刻影响过他们，成员喜好还涵盖老摇滚、民谣、爵士与迷幻噪音。唱片完成时，窗外曾短暂出现的大片空地已被高楼填满，他们只希望这张塞了很多东西的唱片，还能留下空地的丝缕感觉。",
        "tags": ["独立摇滚", "艺术摇滚", "后摇"],
        "palette": {
            "nameZh": "赭石荒原",
            "nameEn": "Ochre Field",
            "bg": "#A38F4C",
            "text": "#16130C",
            "accent": "#F5E6B4",
            "alt": "#6B5C2E",
            "glow": "rgba(245,230,180,0.32)",
            "swatch": ["#A38F4C", "#C9B878", "#7C6E3B", "#211E11"],
        },
        "focal": "54% 50%",
    },
    "37651016": {
        "shortName": "Cassa Nova",
        "description": "卡萨诺瓦，又名半熟王子，是落日飞车继《金桔希子》后的全新录音室作品。九首歌曲述说主人翁卡萨诺瓦的熟成冒险旅程：他的自我意识在追寻爱情的过程中萌芽，有如一朵美丽的玫瑰，在东方遥远宁静的夜里苏醒，温泉里的玉子孵化成了半熟的王子。这张作品企图心旺盛，词曲除延续以往的英文创作，更挑战法文与拉丁文；编曲大胆挑战数位调变技术，搭配乐队复古怀旧的音乐氛围，为亚洲新迷幻注入当代视野。",
        "tags": ["城市流行", "迷幻流行", "独立流行"],
        "palette": {
            "nameZh": "玫瑰白昼",
            "nameEn": "Rose Daylight",
            "bg": "#F2ECE3",
            "text": "#9A3A44",
            "accent": "#5F8F6E",
            "alt": "#E3A6A9",
            "glow": "rgba(154,58,68,0.28)",
            "swatch": ["#F2ECE3", "#D74F5C", "#92A786", "#752631"],
        },
        "focal": "50% 50%",
    },
    "137576313": {
        "shortName": "MEmento·MORI",
        "description": "《MEmento·MORI》是珂拉琪 Collage 于2021年12月发行的首张专辑，Memento mori 源自拉丁语，意指「记住你终将一死」。来自台湾的二人组合由主唱夏子·拉里又斯与吉他手王家权组成，他们在民谣、摇滚、金属与电子声响之间自由游走，将阿美语、台语与华语歌词拼贴成一幅幽暗而艳丽的图景。《MALIYANG》《TALACOWA》《傷心地獄芳花引魂》等作品回望生死、身世与族群记忆，也让珂拉琪拿下第33届金曲奖最佳新人。",
        "tags": ["另类摇滚", "民谣摇滚", "实验电子"],
        "palette": {
            "nameZh": "子夜酸黄",
            "nameEn": "Acid Nocturne",
            "bg": "#0B0B0B",
            "text": "#F2F20A",
            "accent": "#F2F20A",
            "alt": "#6F6E12",
            "glow": "rgba(242,242,10,0.28)",
            "swatch": ["#0B0B0B", "#6F6E12", "#DBDC13", "#F2F20A"],
        },
        "focal": "50% 50%",
    },
    "153153518": {
        "shortName": "马拉美的星期二",
        "description": "用音乐开启沙龙，以创作赋格生活。吴青峰2022年全创作个人专辑《马拉美的星期二》，是一张集结各领域创作者聚会的沙龙：我们听到他的创作如何被艺术、舞蹈、音乐、诗歌所影响，也看到每首歌被创造出的角色与与会嘉宾。专辑以沙龙为基地，邀来小野丽莎、大桥三重唱、孙燕姿、林嘉欣、法国圣马克儿童合唱团、微光古乐集、严俊杰等各领域音乐人合作，用音乐与听众谈天说地，探讨创作的本质。",
        "tags": ["艺术流行", "巴洛克流行", "独立流行"],
        "palette": {
            "nameZh": "海雾沙龙",
            "nameEn": "Sea-Salt Salon",
            "bg": "#49757A",
            "text": "#FAF5E9",
            "accent": "#F5B2B9",
            "alt": "#233844",
            "glow": "rgba(245,178,185,0.32)",
            "swatch": ["#49757A", "#A1A996", "#73536E", "#1D272F"],
        },
        "focal": "50% 45%",
    },
}


def join_artists(ar):
    return " / ".join(a["name"] for a in ar)


def build_album(fid):
    raw = json.load(open(os.path.join(RAW, fid + ".json"), encoding="utf-8"))
    album, songs = raw["album"], raw["songs"]
    cur = CURATION[fid]
    dt = datetime.datetime.fromtimestamp(album["publishTime"] / 1000, TZ)
    release_date = dt.strftime("%Y-%m-%d")
    artists = album.get("artists") or []
    tracks = []
    for s in songs:
        tracks.append({
            "id": str(s["id"]),
            "no": s.get("no"),
            "name": s["name"],
            "artist": join_artists(s.get("ar") or []),
            "durationMs": s["dt"],
        })
    # Preserve NetEase track order (already ordered by no); sort defensively,
    # keeping original relative order when `no` ties/missing.
    if all(isinstance(t["no"], int) for t in tracks):
        tracks.sort(key=lambda t: t["no"])
    entry = {
        "id": str(album["id"]),
        "name": album["name"],
        "shortName": cur.get("shortName", album["name"]),
        "artist": " / ".join(a["name"] for a in artists),
        "artists": [a["name"] for a in artists],
        "artistIds": [str(a["id"]) for a in artists],
        "releaseYear": dt.year,
        "releaseDate": release_date,
        "cover": "assets/covers/%s.webp" % fid,
        "trackCount": len(tracks),
        "company": album.get("company") or "",
        "description": cur["description"],
        "tags": cur["tags"],
        "palette": cur["palette"],
        "focal": cur["focal"],
        "tracks": tracks,
    }
    return entry


def main():
    albums = [build_album(fid) for fid in ORDER]
    doc = {
        "source": "netease-cloud-music",
        "generatedAt": "2026-12-16",
        "albums": albums,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        json.dump(doc, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("wrote", OUT, os.path.getsize(OUT), "bytes")
    for a in albums:
        print(" ", a["id"], a["name"], "|", a["artist"], "|", a["releaseDate"], "|",
              a["trackCount"], "tracks |", a["palette"]["bg"], a["palette"]["nameZh"],
              "|", len(a["description"]), "chars")
    # sanity: cover webp exists
    for a in albums:
        p = os.path.join(ROOT, "echos", a["cover"])
        if not os.path.exists(p):
            print("MISSING COVER:", p)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
