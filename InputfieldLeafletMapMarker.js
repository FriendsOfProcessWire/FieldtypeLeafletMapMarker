/**
 * Display a Leaflet Map and pinpoint a location for InputfieldLeafletMapMarker
 *
 * Address search: the address input is a search field.
 * - While typing, suggestions are shown (Photon, search-as-you-type; Nominatim does not allow autocomplete).
 * - Enter or the search button runs a full Nominatim search. If nothing is found for an input with several
 *   streets ("Street A / Street B 12345 Town") or a postcode, simpler variants are tried.
 * - Results are always listed to choose from (also a single result), duplicates are merged.
 * - A click on a result (or the arrow keys) previews it on the map; "Use this place" (or Enter, or a
 *   double-click) applies it. Escape closes the list and keeps the current location and address.
 * - Coordinates like "53.2109, 14.4038" (e.g. copied from Google Maps) are taken directly.
 * - Focus selects the whole address, so typing replaces it.
 * - Clicking on the map moves the marker.
 *
 */

var InputfieldLeafletMapMarker = {

    options: {
        zoom: 9,
        draggable: true,
        center: null
    },

    // https://operations.osmfoundation.org/policies/nominatim/ - max. 1 request per second, no autocomplete
    nominatimUrl: 'https://nominatim.openstreetmap.org/',
    lastRequest: 0,

    // https://photon.komoot.io - search-as-you-type on OpenStreetMap data (fair use)
    photonUrl: 'https://photon.komoot.io/api/',
    photonLanguages: ['de', 'en', 'fr'],
    suggestDelay: 350,
    suggestMinLength: 3,

    language: function() {
        return document.documentElement.lang || navigator.language || 'en';
    },

    // fetch JSON from Nominatim, at most one request per second
    nominatim: function(endpoint, params) {
        var self = this;
        params = $.extend({ format: 'jsonv2', addressdetails: 1, 'accept-language': self.language() }, params);
        var wait = Math.max(0, self.lastRequest + 1100 - Date.now());
        self.lastRequest = Date.now() + wait;
        return new Promise(function(resolve) { setTimeout(resolve, wait); }).then(function() {
            return fetch(self.nominatimUrl + endpoint + '?' + $.param(params), { headers: { 'Accept': 'application/json' } });
        }).then(function(response) {
            if(!response.ok) throw new Error('HTTP ' + response.status);
            return response.json();
        });
    },

    // suggestions from Photon, places near the map center first
    photon: function(query, center, countries, signal) {
        var self = this;
        // Photon has no country parameter: ask for more and filter here
        var params = { q: query, limit: countries.length ? 20 : 8, lat: center.lat.toFixed(4), lon: center.lng.toFixed(4) };
        var lang = self.language().slice(0, 2).toLowerCase();
        if(self.photonLanguages.indexOf(lang) > -1) params.lang = lang;
        return fetch(self.photonUrl + '?' + $.param(params), { signal: signal }).then(function(response) {
            if(!response.ok) throw new Error('HTTP ' + response.status);
            return response.json();
        }).then(function(data) {
            return (data.features || []).filter(function(f) {
                return !countries.length || countries.indexOf(String((f.properties || {}).countrycode).toLowerCase()) > -1;
            }).slice(0, 8).map(self.fromPhoton);
        });
    },

    // label in the same format for both services: name, street, "postcode town", county, state, country
    label: function(a) {
        var parts = [];
        // skip parts already contained in the label (e.g. a bus stop "Town, Main Street" on "Main Street")
        var add = function(s) {
            s = $.trim(s || '');
            if(s && !parts.some(function(p) { return p.indexOf(s) > -1; })) parts.push(s);
        };
        add(a.name);
        add([a.street, a.housenumber].join(' '));
        add([a.postcode, a.town].join(' '));
        add(a.county);
        add(a.state);
        add(a.country);
        return parts.join(', ');
    },

    // common result format: { lat, lon, label, postcode, bounds: [[south, west], [north, east]] or null, raw }
    fromNominatim: function(r) {
        var a = r.address || {};
        var bb = r.boundingbox;
        var town = a.city || a.town || a.village || a.municipality || a.hamlet || a.suburb;
        var street = a.road || a.pedestrian || a.footway || a.path || a.track;
        return {
            lat: parseFloat(r.lat),
            lon: parseFloat(r.lon),
            label: r.address ? InputfieldLeafletMapMarker.label({
                name: r.name, street: street, housenumber: a.house_number, postcode: a.postcode,
                town: town, county: a.county, state: a.state, country: a.country
            }) : r.display_name,
            postcode: a.postcode || '',
            bounds: bb ? [[parseFloat(bb[0]), parseFloat(bb[2])], [parseFloat(bb[1]), parseFloat(bb[3])]] : null,
            raw: r
        };
    },

    fromPhoton: function(f) {
        var p = f.properties || {};
        var e = p.extent; // [west, north, east, south]
        return {
            lat: f.geometry.coordinates[1],
            lon: f.geometry.coordinates[0],
            label: InputfieldLeafletMapMarker.label({
                name: p.name, street: p.street, housenumber: p.housenumber, postcode: p.postcode,
                town: p.city || p.town || p.village || p.district, county: p.county, state: p.state, country: p.country
            }),
            postcode: p.postcode || '',
            bounds: e ? [[e[3], e[0]], [e[1], e[2]]] : null,
            raw: f
        };
    },

    // "53.2109, 14.4038", "53.2109 14.4038" or "53,2109; 14,4038" -> [lat, lng] or null
    parseCoordinates: function(text) {
        var m = text.match(/^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/) ||
                text.match(/^\s*(-?\d{1,2}(?:,\d+)?)\s*[;\s]\s*(-?\d{1,3}(?:,\d+)?)\s*$/);
        if(!m) return null;
        var lat = parseFloat(m[1].replace(',', '.')), lng = parseFloat(m[2].replace(',', '.'));
        if(isNaN(lat) || isNaN(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
        return [lat, lng];
    },

    // simpler variants of a query that found nothing: one street at a time, then without postcode
    queryVariants: function(query) {
        var variants = [];
        var tail = '';
        var m = query.match(/(\s+\d{4,5}\s+[^\/,&]+|,\s*[^\/,&]+)$/); // "12345 Town" or ", Town" at the end
        var body = query;
        if(m) { tail = m[1].trim().replace(/^,\s*/, ''); body = query.slice(0, m.index); }
        var streets = body.split(/\s*(?:\/|&|\+|\bund\b|\band\b)\s*/i).filter(function(s) { return s.trim().length; });
        if(streets.length > 1) {
            streets.forEach(function(street) { variants.push((street + ' ' + tail).trim()); });
        }
        var withoutPostcode = query.replace(/\b\d{4,5}\b/g, ' ').replace(/\s+/g, ' ').trim();
        if(withoutPostcode !== query) {
            if(streets.length > 1) {
                streets.forEach(function(street) { variants.push((street + ' ' + tail.replace(/\b\d{4,5}\b/g, '')).replace(/\s+/g, ' ').trim()); });
            } else {
                variants.push(withoutPostcode);
            }
        }
        return variants.filter(function(v, i) { return v && v !== query && variants.indexOf(v) === i; });
    },

    init: function(mapId, lat, lng, zoom, mapType, provider) {

        var self = this;
        var mapElement = document.getElementById(mapId);
        var options = InputfieldLeafletMapMarker.options;

        if(zoom < 1) zoom = 9;
        options.zoom = parseInt(zoom);

        var map = L.map(mapElement).setView([lat, lng], options.zoom);
        L.tileLayer.provider(provider).addTo(map);

        var marker = L.marker([lat, lng], { draggable: options.draggable }).addTo(map);
        var previewMarker = null; // shows a result before it is applied

        var $map = $('#' + mapId);
        var i18n = $map.data('i18n') || {};
        var $wrap = $map.parent();
        var countries = String($map.attr('data-countries') || '').split(',').filter(function(c) { return c.length; });
        var sortByPostcode = $map.attr('data-sort-postcode') === '1';
        var $lat = $wrap.find(".InputfieldLeafletMapMarkerLat input[type=text]");
        var $lng = $wrap.find(".InputfieldLeafletMapMarkerLng input[type=text]");
        var $address = $wrap.find(".InputfieldLeafletMapMarkerAddress");
        var $addr = $address.find("input[type=text]");
        var $addrJS = $address.find("input[name$=_js_geocode_address]");
        var $raw = $address.find("input[name$=_raw]");
        var $searchButton = $address.find(".InputfieldLeafletMapMarkerSearchButton");
        var $message = $address.find(".InputfieldLeafletMapMarkerMessage");
        var $results = $address.find(".InputfieldLeafletMapMarkerResults");
        var $zoom = $wrap.find(".InputfieldLeafletMapMarkerZoom input[type=number]");

        var items = [];       // results currently listed
        var active = -1;      // index of the previewed result
        var suggestTimer = null;
        var suggestAbort = null;
        var suggestSeq = 0;
        var committedAddress = $addr.val(); // address of the current marker position
        var committedZoom = map.getZoom();   // zoom before a preview, restored by Escape

        $lat.val(marker.getLatLng().lat);
        $lng.val(marker.getLatLng().lng);
        $zoom.val(map.getZoom());

        function message(text, isError) {
            if(!text) { $message.attr('hidden', true).text(''); return; }
            $message.text(text).toggleClass('InputfieldLeafletMapMarkerMessageError', !!isError).removeAttr('hidden');
        }

        function removePreview() {
            if(previewMarker) { map.removeLayer(previewMarker); previewMarker = null; }
        }

        function clearResults() {
            items = [];
            active = -1;
            removePreview();
            $results.attr('hidden', true).empty();
        }

        // stop pending suggestions (a newer input or a full search replaces them)
        function cancelSuggest() {
            clearTimeout(suggestTimer);
            suggestSeq++;
            if(suggestAbort) { suggestAbort.abort(); suggestAbort = null; }
        }

        // fill in the address (and the raw data) for the marker position
        function reverseGeocode() {
            var pos = marker.getLatLng();
            self.nominatim('reverse', { lat: pos.lat, lon: pos.lng, zoom: 18 }).then(function(r) {
                if(r && r.display_name) {
                    committedAddress = r.display_name;
                    $addr.val(r.display_name);
                    $addrJS.val(r.display_name);
                    $raw.val(JSON.stringify(r));
                }
            }).catch(function() { /* address stays as it is */ });
        }

        function updateInputs() {
            $lat.val(marker.getLatLng().lat);
            $lng.val(marker.getLatLng().lng);
            $zoom.val(map.getZoom());
        }

        // move the marker and update the inputs
        function setLocation(latlng, zoomTo) {
            marker.setLatLng(latlng);
            var z = Math.max(map.getZoom(), zoomTo || 0);
            map.setView(marker.getLatLng(), z);
            updateInputs();
        }

        // show a result on the map, the field values stay as they are
        function preview(index) {
            if(index < 0 || index >= items.length) return;
            active = index;
            var item = items[index];
            var latlng = L.latLng(item.lat, item.lon);
            if(!previewMarker) {
                // an HTML icon (not an SVG path): admin themes may style SVG elements
                previewMarker = L.marker(latlng, {
                    icon: L.divIcon({ className: 'InputfieldLeafletMapMarkerPreview', iconSize: [26, 26], iconAnchor: [13, 13] }),
                    clickable: false,
                    keyboard: false,
                    zIndexOffset: 1000
                }).addTo(map);
            } else {
                previewMarker.setLatLng(latlng);
            }
            // streets and places are shown completely, single points closely
            var bounds = item.bounds ? L.latLngBounds(item.bounds) : null;
            if(bounds && !bounds.getNorthEast().equals(bounds.getSouthWest())) {
                map.fitBounds(bounds.extend(latlng), { padding: [30, 30], maxZoom: 17 });
            } else {
                map.setView(latlng, 16);
            }
            $results.children().each(function(i) {
                var isActive = i === index;
                $(this).toggleClass('InputfieldLeafletMapMarkerResultActive', isActive)
                    .find('.InputfieldLeafletMapMarkerResult').attr('aria-pressed', isActive ? 'true' : 'false');
                $(this).find('.InputfieldLeafletMapMarkerApply').prop('hidden', !isActive);
            });
            var li = $results.children().get(index);
            if(li && li.scrollIntoView) li.scrollIntoView({ block: 'nearest' });
            message(i18n.previewHint);
        }

        function applyResult(index) {
            var item = items[index];
            if(!item) return;
            if(active !== index) preview(index); // show the place as in the preview
            marker.setLatLng([item.lat, item.lon]);
            updateInputs();
            committedAddress = item.label;
            $addr.val(item.label);
            $addrJS.val(item.label); // the PHP geocoder does not need to run again
            $raw.val(JSON.stringify(item.raw));
            clearResults();
            message(i18n.applied);
        }

        function showResults(results, label) {
            // merge duplicates (e.g. several segments of the same street)
            var seen = {};
            items = results.filter(function(r) {
                if(!r.label || seen[r.label]) return false;
                seen[r.label] = true;
                return true;
            });
            if(sortByPostcode) {
                // places without postcode (towns, regions) last; same postcode keeps the order of relevance
                items = items.map(function(r, i) { return { r: r, i: i }; }).sort(function(a, b) {
                    var pa = a.r.postcode, pb = b.r.postcode;
                    if(pa && !pb) return -1;
                    if(!pa && pb) return 1;
                    if(pa !== pb) return pa < pb ? -1 : 1;
                    return a.i - b.i;
                }).map(function(x) { return x.r; });
            }
            active = -1;
            removePreview();
            $results.empty();
            if(!items.length) { $results.attr('hidden', true); return; }
            items.forEach(function(r, i) {
                var $button = $("<button type='button' class='InputfieldLeafletMapMarkerResult' aria-pressed='false'></button>").text(r.label);
                $button.append(' ', $("<span class='InputfieldLeafletMapMarkerResultCoords'></span>").text(r.lat.toFixed(5) + ', ' + r.lon.toFixed(5)));
                $button.on('click', function() { preview(i); });
                $button.on('dblclick', function() { applyResult(i); });
                var $apply = $("<button type='button' class='ui-button ui-state-default InputfieldLeafletMapMarkerApply' hidden></button>")
                    .text(i18n.apply)
                    .on('click', function() { applyResult(i); });
                $results.append($('<li></li>').append($button, $apply));
            });
            message(label);
            $results.removeAttr('hidden');
        }

        // suggestions while typing
        function suggest() {
            var query = $.trim($addr.val());
            cancelSuggest();
            if(query.length < self.suggestMinLength || self.parseCoordinates(query)) {
                clearResults();
                message('');
                return;
            }
            var seq = suggestSeq;
            suggestTimer = setTimeout(function() {
                suggestAbort = window.AbortController ? new AbortController() : null;
                self.photon(query, map.getCenter(), countries, suggestAbort ? suggestAbort.signal : undefined).then(function(results) {
                    if(seq !== suggestSeq) return; // outdated
                    if(results.length) showResults(results, i18n.suggestions);
                    else { clearResults(); message(i18n.noSuggestions); }
                }).catch(function() { /* Enter still runs the full search */ });
            }, self.suggestDelay);
        }

        function searchParams(params) {
            if(countries.length) params.countrycodes = countries.join(',');
            return params;
        }

        // full search (Enter or search button)
        function search() {
            var query = $.trim($addr.val());
            cancelSuggest();
            clearResults();
            if(!query) return;

            var coords = self.parseCoordinates(query);
            if(coords) {
                setLocation(coords, 16);
                message(i18n.applied);
                reverseGeocode();
                return;
            }

            var seq = suggestSeq;
            message(i18n.searching);
            self.nominatim('search', searchParams({ q: query, limit: 8 })).then(function(results) {
                if(seq !== suggestSeq) return; // the input changed meanwhile
                if(results.length) return showResults(results.map(self.fromNominatim), i18n.choose);
                // nothing found: try simpler variants and show what they find
                var variants = self.queryVariants(query);
                var found = [];
                return variants.reduce(function(chain, variant) {
                    return chain.then(function() {
                        if(found.length >= 3) return; // enough to choose from, spare the remaining requests
                        return self.nominatim('search', searchParams({ q: variant, limit: 5 })).then(function(r) { found = found.concat(r); });
                    });
                }, Promise.resolve()).then(function() {
                    if(seq !== suggestSeq) return;
                    if(found.length) showResults(found.map(self.fromNominatim), i18n.similar);
                    else message(i18n.noResults, true);
                });
            }).catch(function() {
                if(seq === suggestSeq) message(i18n.error, true);
            });
        }

        // close the list, keep the current location and its address
        function cancel() {
            cancelSuggest();
            $addr.val(committedAddress);
            var hadPreview = !!previewMarker;
            clearResults();
            message('');
            if(hadPreview) map.setView(marker.getLatLng(), committedZoom);
        }

        $addr.on('input', suggest);

        // focus selects the whole address: typing replaces it, a click by mistake keeps it
        var selectOnMouseup = false;
        $addr.on('focus', function() {
            var el = this;
            el.select();
            selectOnMouseup = true;
        });
        $addr.on('mouseup', function(event) {
            // Safari and Chrome remove the selection on the mouseup of the focusing click
            if(selectOnMouseup) { event.preventDefault(); selectOnMouseup = false; }
        });
        $addr.on('blur', function() { selectOnMouseup = false; });

        $addr.on('keydown', function(event) {
            var key = event.key;
            if(key === 'ArrowDown' || key === 'ArrowUp') {
                if(!items.length) return;
                event.preventDefault();
                var next = key === 'ArrowDown' ? active + 1 : active - 1;
                if(next < 0) next = items.length - 1;
                if(next >= items.length) next = 0;
                preview(next);
            } else if(key === 'Enter' || event.keyCode === 13) {
                // Enter never submits the page form: apply the previewed result or search
                event.preventDefault();
                if(active > -1) applyResult(active);
                else search();
            } else if(key === 'Escape' || key === 'Esc') {
                if(items.length || previewMarker || $addr.val() !== committedAddress) { event.preventDefault(); cancel(); }
            }
        });

        $searchButton.on('click', function(event) {
            event.preventDefault();
            search();
        });

        $zoom.on('change', function() {
            map.setZoom($zoom.val());
            map.setView(marker.getLatLng());
        });

        // coordinates typed in by hand: move the marker, keep the zoom level
        $lat.add($lng).on('change', function() {
            var lat = parseFloat(String($lat.val()).replace(',', '.'));
            var lng = parseFloat(String($lng.val()).replace(',', '.'));
            if(isNaN(lat) || isNaN(lng)) return;
            setLocation([lat, lng], 13);
            reverseGeocode();
        });

        marker.on('dragend', function() {
            clearResults();
            message('');
            var result = marker.getLatLng();
            $lat.val(result.lat).trigger('change.custom');
            $lng.val(result.lng).trigger('change.custom');
            reverseGeocode();
        });

        // a click on the map moves the marker there
        map.on('click', function(event) {
            setLocation(event.latlng);
            clearResults();
            message('');
            reverseGeocode();
        });

        // the zoom input always shows the zoom of the map as it is seen
        map.on('zoomend', function() {
            $zoom.val(map.getZoom());
            if(!previewMarker) committedZoom = map.getZoom();
        });

        // Safari (macOS trackpad pinch) sends gesture events instead of wheel events, which Leaflet 0.7
        // does not handle: without this the whole page is zoomed instead of the map
        var gestureZoom = null, gestureTarget = null;
        mapElement.addEventListener('gesturestart', function(e) { e.preventDefault(); gestureZoom = gestureTarget = map.getZoom(); });
        mapElement.addEventListener('gesturechange', function(e) {
            e.preventDefault();
            if(gestureZoom === null || !e.scale) return;
            gestureTarget = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), Math.round(gestureZoom + Math.log(e.scale) / Math.LN2)));
            if(gestureTarget !== map.getZoom()) map.setZoom(gestureTarget);
        });
        mapElement.addEventListener('gestureend', function(e) {
            e.preventDefault();
            // steps during a running zoom animation are skipped by Leaflet: apply the final zoom afterwards
            var target = gestureTarget;
            gestureZoom = gestureTarget = null;
            if(target === null) return;
            setTimeout(function() { if(target !== map.getZoom()) map.setZoom(target); }, 300);
        });

        // Get closed wrappers around the map.
        var $inputFields = $map.parents('.Inputfield.InputfieldStateCollapsed');

        // Refresh the map when any of the wrappers open.
        $inputFields.on('opened', function() {
            window.setTimeout(function() {
                map.invalidateSize();
            }, 200);
        });
    }
};

function initializeLeafletMap() {
    $(".InputfieldLeafletMapMarkerMap").each(function(item) {
        var $t = $(this);
        if (!$t.children().length) {
            InputfieldLeafletMapMarker.init($t.attr('id'), $t.attr('data-lat'), $t.attr('data-lng'), $t.attr('data-zoom'), $t.attr('data-type'), $t.attr('data-provider'));
        }
    });
}

$(document).ready(function() {
    initializeLeafletMap();
    $(document).on('reloaded', '.InputfieldLeafletMapMarker', initializeLeafletMap);
});
