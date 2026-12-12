/**
 * Display a Leaflet Map and pinpoint a location for InputfieldLeafletMapMarker
 *
 * Address search: the address input is a search field. Results of the Nominatim search are always shown
 * as a list to choose from (also a single result), duplicates are merged. Coordinates like
 * "53.2109, 14.4038" (e.g. copied from Google Maps) are taken directly. If nothing is found for an
 * input with several streets ("Street A / Street B 12345 Town") or a postcode, simpler variants are
 * tried. Clicking on the map moves the marker.
 *
 */

var InputfieldLeafletMapMarker = {

    options: {
        zoom: 9,
        draggable: true,
        center: null
    },

    // https://operations.osmfoundation.org/policies/nominatim/ - max. 1 request per second
    nominatimUrl: 'https://nominatim.openstreetmap.org/',
    lastRequest: 0,

    // fetch JSON from Nominatim, at most one request per second
    nominatim: function(endpoint, params) {
        var self = this;
        var lang = document.documentElement.lang || navigator.language || 'en';
        params = $.extend({ format: 'jsonv2', addressdetails: 1, 'accept-language': lang }, params);
        var wait = Math.max(0, self.lastRequest + 1100 - Date.now());
        self.lastRequest = Date.now() + wait;
        return new Promise(function(resolve) { setTimeout(resolve, wait); }).then(function() {
            return fetch(self.nominatimUrl + endpoint + '?' + $.param(params), { headers: { 'Accept': 'application/json' } });
        }).then(function(response) {
            if(!response.ok) throw new Error('HTTP ' + response.status);
            return response.json();
        });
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

        // the search control on the map (magnifier) stays available
        var geocoder = L.Control.geocoder({ placeholder: '' }).addTo(map);

        var marker = L.marker([lat, lng], { draggable: options.draggable }).addTo(map);

        var $map = $('#' + mapId);
        var i18n = $map.data('i18n') || {};
        var $lat = $map.siblings(".InputfieldLeafletMapMarkerLat").find("input[type=text]");
        var $lng = $map.siblings(".InputfieldLeafletMapMarkerLng").find("input[type=text]");
        var $address = $map.siblings(".InputfieldLeafletMapMarkerAddress");
        var $addr = $address.find("input[type=text]");
        var $addrJS = $address.find("input[name$=_js_geocode_address]");
        var $raw = $address.find("input[name$=_raw]");
        var $searchButton = $address.find(".InputfieldLeafletMapMarkerSearchButton");
        var $message = $address.find(".InputfieldLeafletMapMarkerMessage");
        var $results = $address.find(".InputfieldLeafletMapMarkerResults");
        var $zoom = $map.siblings(".InputfieldLeafletMapMarkerZoom").find("input[type=number]");

        $lat.val(marker.getLatLng().lat);
        $lng.val(marker.getLatLng().lng);
        $zoom.val(map.getZoom());

        function message(text, isError) {
            if(!text) { $message.attr('hidden', true).text(''); return; }
            $message.text(text).toggleClass('InputfieldLeafletMapMarkerMessageError', !!isError).removeAttr('hidden');
        }

        function clearResults() {
            $results.attr('hidden', true).empty();
        }

        // fill in the address (and the raw data) for the marker position
        function reverseGeocode() {
            var pos = marker.getLatLng();
            self.nominatim('reverse', { lat: pos.lat, lon: pos.lng, zoom: 18 }).then(function(r) {
                if(r && r.display_name) {
                    $addr.val(r.display_name);
                    $addrJS.val(r.display_name);
                    $raw.val(JSON.stringify(r));
                }
            }).catch(function() { /* address stays as it is */ });
        }

        // move the marker and update the inputs
        function setLocation(latlng, zoomTo) {
            marker.setLatLng(latlng);
            var z = Math.max(map.getZoom(), zoomTo || 0);
            map.setView(marker.getLatLng(), z);
            $lat.val(marker.getLatLng().lat);
            $lng.val(marker.getLatLng().lng);
            $zoom.val(map.getZoom());
        }

        function applyResult(r) {
            setLocation([parseFloat(r.lat), parseFloat(r.lon)], 16);
            $addr.val(r.display_name);
            $addrJS.val(r.display_name); // the PHP geocoder does not need to run again
            $raw.val(JSON.stringify(r));
            clearResults();
            message(i18n.applied);
        }

        function showResults(results, label) {
            // merge duplicates (e.g. several segments of the same street)
            var seen = {};
            results = results.filter(function(r) {
                if(seen[r.display_name]) return false;
                seen[r.display_name] = true;
                return true;
            });
            $results.empty();
            results.forEach(function(r) {
                var $button = $("<button type='button' class='InputfieldLeafletMapMarkerResult'></button>").text(r.display_name);
                $button.on('click', function() { applyResult(r); });
                $results.append($('<li></li>').append($button));
            });
            message(label);
            $results.removeAttr('hidden');
        }

        function search() {
            var query = $.trim($addr.val());
            clearResults();
            if(!query) return;

            var coords = self.parseCoordinates(query);
            if(coords) {
                setLocation(coords, 16);
                message(i18n.applied);
                reverseGeocode();
                return;
            }

            message(i18n.searching);
            self.nominatim('search', { q: query, limit: 8 }).then(function(results) {
                if(results.length) return showResults(results, i18n.choose);
                // nothing found: try simpler variants and show what they find
                var variants = self.queryVariants(query);
                var found = [];
                return variants.reduce(function(chain, variant) {
                    return chain.then(function() {
                        if(found.length >= 3) return; // enough to choose from, spare the remaining requests
                        return self.nominatim('search', { q: variant, limit: 5 }).then(function(r) { found = found.concat(r); });
                    });
                }, Promise.resolve()).then(function() {
                    if(found.length) showResults(found, i18n.similar);
                    else message(i18n.noResults, true);
                });
            }).catch(function() {
                message(i18n.error, true);
            });
        }

        // Enter in the address field searches instead of submitting the page form
        $addr.on('keydown', function(event) {
            if(event.key === 'Enter' || event.keyCode === 13) {
                event.preventDefault();
                search();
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

        // search control on the map (magnifier)
        geocoder.markGeocode = function(result) {
            marker.setLatLng(result.center);
            map.fitBounds(result.bbox);
            $lat.val(result.center.lat);
            $lng.val(result.center.lng);
            $addr.val(result.name);
            $addrJS.val(result.name);
            $raw.val(JSON.stringify(result.properties));
        };

        marker.on('dragend', function() {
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

        map.on('zoomend', function() {
            $zoom.val(map.getZoom());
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
