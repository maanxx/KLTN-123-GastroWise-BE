"""
Controlled Scraper Snapshot Exporter for ShopeeFood/Foody.vn (M10.2.2):

- Separates scraping from database ingestion: NEVER connects to MongoDB and NEVER
  executes delete_many({}) or direct database writes.
- Preserves raw upstream Foody `initData` fields (including AvgPointList, PriceMin/Max,
  Latitude/Longtitude, OpeningTime, Cuisines, LstCategory) for validation & normalization
  by `scripts/ingestion/ingest.ts` or `scripts/ingestion/ingest-food-dataset.ts`.
- Respects access controls: never attempts to bypass CAPTCHA or anti-bot gates.

Usage:
  python3 crawl_shopeefood.py --out .temp/foody_raw_snapshot.json
  npx ts-node -r tsconfig-paths/register scripts/ingestion/ingest.ts --file=.temp/foody_raw_snapshot.json --dry-run
"""

import argparse
import json
import re
import time
from urllib.parse import urlparse
from datetime import datetime
import os

import requests
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.chrome.options import Options

URL_CONFIGS = [
    {"url": "https://shopeefood.vn/ho-chi-minh/food/danh-sach-dia-diem-phuc-vu-food-giao-tan-noi", "tags": "ĐỒ ĂN"},
    {"url": "https://shopeefood.vn/ho-chi-minh/food/danh-sach-dia-diem-phuc-vu-drink-giao-tan-noi", "tags": "ĐỒ UỐNG"},
    {"url": "https://shopeefood.vn/ho-chi-minh/food/danh-sach-dia-diem-phuc-vu-vegetarian-giao-tan-noi", "tags": "ĐỒ CHAY"},
    {"url": "https://shopeefood.vn/ho-chi-minh/food/danh-sach-dia-diem-phuc-vu-cake-bakery-giao-tan-noi", "tags": "BÁNH KEM"},
    {"url": "https://shopeefood.vn/ho-chi-minh/food/danh-sach-dia-diem-phuc-vu-soup-based-giao-tan-noi", "tags": "MÌ PHỞ"},
    {"url": "https://shopeefood.vn/ho-chi-minh/food/danh-sach-dia-diem-phuc-vu-desserts-giao-tan-noi", "tags": "TRÁNG MIỆNG"},
    {"url": "https://shopeefood.vn/ho-chi-minh/food/danh-sach-dia-diem-phuc-vu-hotpot-giao-tan-noi", "tags": "MÓN LẨU"},
    {"url": "https://shopeefood.vn/ho-chi-minh/food/danh-sach-dia-diem-phuc-vu-pizza-pasta-burger-giao-tan-noi", "tags": "PIZZA/BURGER"},
    {"url": "https://shopeefood.vn/ho-chi-minh/food/danh-sach-dia-diem-phuc-vu-sushi-giao-tan-noi", "tags": "SUSHI"},
    {"url": "https://shopeefood.vn/ho-chi-minh/food/danh-sach-dia-diem-phuc-vu-rice-giao-tan-noi", "tags": "CƠM HỘP"}
]

MAX_SCROLLS_PER_PAGE = 30
REQUEST_DELAY_SECONDS = 1.0  

FOODY_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "vi-VN,vi;q=0.9",
    "x-requested-with": "XMLHttpRequest"
}
INIT_DATA_PATTERN = re.compile(r"var\s+initData\s*=\s*(\{.*?\});", re.DOTALL)

# --- GIAI ĐOẠN 1 ---
def extract_slug_from_href(href: str) -> str | None:
    if not href:
        return None
    try:
        path = urlparse(href).path if href.startswith("http") else href
        parts = [p for p in path.split("/") if p]
        if len(parts) >= 2 and parts[0] == "ho-chi-minh":
            slug = parts[1]
            if slug and slug not in ("food", "danh-sach-dia-diem-giao-tan-noi"):
                return slug
    except Exception:
        pass
    return None

def collect_slugs_via_selenium() -> dict:
    print("🕷️ [Giai đoạn 1] Khởi động Chrome để thu thập link quán ăn...")
    options = Options()
    options.add_argument("--headless=new")
    options.add_argument("--disable-gpu")
    options.add_argument("--no-sandbox")
    options.add_argument(
        "user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    )
    driver = webdriver.Chrome(options=options)
    slug_to_tags = {}

    try:
        for idx, config in enumerate(URL_CONFIGS):
            url = config["url"]
            current_tags = config["tags"]
            print(f"\n🌐 Danh mục {idx + 1}/{len(URL_CONFIGS)}: {url}")
            try:
                driver.get(url)
                time.sleep(3)
                for _ in range(MAX_SCROLLS_PER_PAGE):
                    driver.execute_script("window.scrollBy(0, 800);")
                    time.sleep(1.0)
                anchors = driver.find_elements(By.TAG_NAME, "a")
                found_this_page = 0
                for a in anchors:
                    try:
                        href = a.get_attribute("href")
                    except Exception:
                        continue
                    slug = extract_slug_from_href(href)
                    if slug and slug not in slug_to_tags:
                        slug_to_tags[slug] = current_tags
                        found_this_page += 1
                print(f"   📌 Thu thập được {found_this_page} link mới")
            except Exception as e:
                print(f"   ⚠️ Lỗi khi xử lý danh mục này: {e}")
                continue
    finally:
        driver.quit()
    return slug_to_tags

# --- GIAI ĐOẠN 2 & 3 ---
def format_price(p):
    return f"{int(p):,}đ".replace(",", ".") if p else ""

def parse_foody_date(date_str: str) -> datetime:
    if not date_str:
        return datetime.now()
    match = re.search(r'/Date\((\d+)(?:[+-]\d+)?\)/', date_str)
    if match:
        timestamp_ms = int(match.group(1))
        return datetime.fromtimestamp(timestamp_ms / 1000.0)
    try:
        return datetime.fromisoformat(date_str)
    except:
        return datetime.now()

def fetch_restaurant_detail_and_reviews(slug: str, tags: str, driver) -> tuple:
    url = f"https://www.foody.vn/ho-chi-minh/{slug}"
    session = requests.Session()
    try:
        resp = session.get(url, headers=FOODY_HEADERS, timeout=10)
    except Exception as e:
        return None, [], []
    if resp.status_code != 200:
        return None, [], []

    match = INIT_DATA_PATTERN.search(resp.text)
    if not match:
        return None, [], []
    try:
        data = json.loads(match.group(1))
    except json.JSONDecodeError:
        return None, [], []

    # Format Opening Time
    opening_time_str = ""
    opening_time = data.get("OpeningTime")
    if opening_time and isinstance(opening_time, list) and len(opening_time) > 0:
        op = opening_time[0]
        t_open = op.get("TimeOpen", {})
        t_close = op.get("TimeClose", {})
        if t_open and t_close:
            opening_time_str = f"{t_open.get('Hours',0):02d}:{t_open.get('Minutes',0):02d} - {t_close.get('Hours',0):02d}:{t_close.get('Minutes',0):02d}"

    # Format Price Range
    p_min = data.get("PriceMin")
    p_max = data.get("PriceMax")
    price_range = ""
    if p_min and p_max:
        price_range = f"{format_price(p_min)} - {format_price(p_max)}"
    elif p_min:
        price_range = format_price(p_min)

    cuisines = [c.get("Name") for c in data.get("Cuisines", []) if c.get("Name")]
    restaurant_id = data.get("RestaurantID")

    # Preserve raw Foody fields for controlled normalization & validation
    info = {
        "RestaurantID": restaurant_id,
        "Name": data.get("Name"),
        "Address": data.get("Address"),
        "District": data.get("District"),
        "Area": data.get("Area"),
        "CityID": data.get("CityID"),
        "City": data.get("City"),
        "AvgRating": data.get("AvgRating"),
        "AvgPointList": data.get("AvgPointList") or [],
        "TotalReview": data.get("TotalReview"),
        "Latitude": data.get("Latitude"),
        "Longtitude": data.get("Longtitude"),
        "PriceMin": p_min,
        "PriceMax": p_max,
        "OpeningTime": opening_time or [],
        "Cuisines": data.get("Cuisines") or [],
        "LstCategory": data.get("LstCategory") or [],
        "MetaKeywords": data.get("MetaKeywords"),
        "tags": tags,
        "ResUrlRewrite": data.get("ResUrlRewrite") or slug,
        "MicrositeUrl": data.get("MicrositeUrl") or url,
        "PictureModel": data.get("PictureModel") or {},
        "Mobile": data.get("Mobile") or data.get("Phone") or "",
        "IsActive": data.get("IsActive"),
        "IsDelete": data.get("IsDelete"),
        "RestaurantStatus": data.get("RestaurantStatus"),
    }

    # GIAI ĐOẠN 3: LẤY REVIEWS THẬT
    reviews = []
    if restaurant_id:
        review_url = f"https://www.foody.vn/__get/Review/ResLoadMore?ResId={restaurant_id}&LastId=&Count=15&Type=1"
        try:
            r_resp = session.get(review_url, headers=FOODY_HEADERS, timeout=10)
            if r_resp.status_code == 200:
                items = r_resp.json().get("Items", [])
                for item in items:
                    created_date_raw = item.get("CreatedDate", "")
                    actual_date = parse_foody_date(created_date_raw)
                    reviews.append({
                        "restaurantId": str(restaurant_id),
                        "userId": str(item.get("Owner", {}).get("Id", "")),
                        "userName": item.get("Owner", {}).get("DisplayName", "Ẩn danh"),
                        "rating": float(item.get("AvgRating", 0)),
                        "comment": item.get("Description", ""),
                        "createdAt": actual_date,
                        "updatedAt": actual_date
                    })
        except Exception as e:
            pass 

    # GIAI ĐOẠN 4: LẤY THỰC ĐƠN (MENU) QUA SHOPEEFOOD DOM
    menus = []
    if restaurant_id:
        try:
            driver.get(f"https://shopeefood.vn/ho-chi-minh/{slug}")
            time.sleep(4)
            rows = driver.find_elements(By.CSS_SELECTOR, ".item-restaurant-row")
            for row in rows:
                try:
                    name_elems = row.find_elements(By.CSS_SELECTOR, ".item-restaurant-name")
                    if not name_elems: continue
                    name = name_elems[0].text
                    
                    price_elems = row.find_elements(By.CSS_SELECTOR, ".current-price")
                    price_str = price_elems[0].text if price_elems else ""
                    price_val = 0
                    if price_str:
                        price_num = re.sub(r'[^\d]', '', price_str)
                        if price_num: price_val = float(price_num)
                        
                    img_elems = row.find_elements(By.CSS_SELECTOR, ".item-restaurant-img img")
                    img_url = img_elems[0].get_attribute("src") if img_elems else ""
                    
                    desc_elems = row.find_elements(By.CSS_SELECTOR, ".item-restaurant-desc")
                    desc = desc_elems[0].text if desc_elems else ""
                    
                    menus.append({
                        "restaurantId_temp": str(restaurant_id),
                        "name": name,
                        "description": desc,
                        "price": price_val,
                        "image": img_url,
                        "tags": []
                    })
                except:
                    pass
        except:
            pass

    return info, reviews, menus


# --- MAIN (FILE SNAPSHOT EXPORT ONLY — NO DIRECT DB WRITES) ---
def run_crawler(out_path: str = ".temp/foody_raw_snapshot.json", max_restaurants: int = 500):
    print("🕷️ Starting controlled Foody/ShopeeFood snapshot capture (no direct DB writes)...")

    # Phase 1
    slug_to_tags = collect_slugs_via_selenium()
    print(f"\n🎯 [Giai đoạn 1] HOÀN TẤT. Tổng số quán tìm được: {len(slug_to_tags)}")

    if not slug_to_tags:
        print("⚠️ No restaurant slugs collected (target may have access controls or CAPTCHA). Exiting without writes.")
        return

    slugs_limited = {}
    for i, (k, v) in enumerate(slug_to_tags.items()):
        if i >= max_restaurants:
            break
        slugs_limited[k] = v
    slug_to_tags = slugs_limited

    print(f"\n🕷️ [Giai đoạn 2, 3 & 4] Đang lấy dữ liệu cho {len(slug_to_tags)} quán...")
    scraped_restaurants = []
    scraped_menus = []
    total = len(slug_to_tags)

    options = Options()
    options.add_argument("--headless=new")
    options.add_argument("--disable-gpu")
    options.add_argument("--no-sandbox")
    options.add_argument(
        "user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    )
    driver = webdriver.Chrome(options=options)
    driver.set_page_load_timeout(15)

    try:
        for i, (slug, tags) in enumerate(slug_to_tags.items(), start=1):
            print(f"   [{i}/{total}] Đang tải: {slug}")
            info, _reviews, menus = fetch_restaurant_detail_and_reviews(slug, tags, driver)
            if info and info.get("RestaurantID"):
                info["dishes"] = [m for m in menus]
                scraped_restaurants.append(info)
                scraped_menus.extend(menus)
            time.sleep(REQUEST_DELAY_SECONDS)
    finally:
        try:
            driver.quit()
        except Exception:
            pass

    print(f"\n🎉 HOÀN TẤT! Thu thập được {len(scraped_restaurants)} quán ăn và {len(scraped_menus)} món ăn.")

    if not scraped_restaurants:
        print("⚠️ Không có dữ liệu nào để xuất.")
        return

    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(scraped_restaurants, f, ensure_ascii=False, indent=2, default=str)

    print(f"✅ Đã lưu snapshot JSON thô tại: {out_path}")
    print("👉 Bước tiếp theo (chạy dry-run trước):")
    print(f"   npx ts-node -r tsconfig-paths/register scripts/ingestion/ingest.ts --file={out_path} --dry-run")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Controlled Foody/ShopeeFood snapshot exporter (no DB writes).")
    parser.add_argument("--out", default=".temp/foody_raw_snapshot.json", help="Output JSON snapshot file path")
    parser.add_argument("--limit", type=int, default=500, help="Maximum restaurants to capture")
    args = parser.parse_args()
    run_crawler(out_path=args.out, max_restaurants=args.limit)